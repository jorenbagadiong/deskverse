# Tempo scheduling (DV-007A Phases A–D)

Phase A adds Tempo's scheduling contract, database schema and server-side
rules. Phase B adds the local scheduling APIs. Phase C adds the owner's
`/schedule` page. DV-007A stays in progress until final acceptance.

**Scheduled never means Published.** Tempo has no publishing integration,
credentials or outbound calls. A schedule reaching its time becomes
**Due — Awaiting Relay**, never Published; publishing stays with the future Relay milestone.

## Contract

`src/lib/tempo/` (client-safe) and `src/server/tempo/store.ts` (server):

| Concept            | Rule                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Approved content   | A schedule pins the exact Pixel deliverable (ID, version, SHA-256), Vera review (ID, version, checksum) and human `approval_decisions.id`. Composite foreign keys tie them together. |
| Live eligibility   | Every create, reschedule and reconfirmation calls the existing `approvalEligibility()` inside the transaction. A saved approval receipt is never used.                               |
| Platform           | The platform the video was produced and approved for (the frozen ticket snapshot).                                                                                                   |
| Time               | Stored as a UTC `timestamptz` at minute precision, with the entered IANA zone, local date and time, and UTC offset.                                                                  |
| Owner time zone    | One canonical IANA zone in `tempo_settings`. Daily quotas, day locks and publishing windows use it only. The zone a time is entered in never changes the quota day.                  |
| Daily limits       | Global limit, default **1 video per owner-zone day across all platforms**. Optional per-platform caps, each at most the global limit.                                                |
| Publishing windows | Optional weekly windows in the owner zone (`{ days: [0–6], start: "HH:MM", end: "HH:MM" }`, end exclusive, no overnight windows). None means any time.                               |
| DST                | A local time in a spring-forward gap is refused. A time in a fall-back overlap is refused unless `offsetMinutes` picks one of the two instants.                                      |
| Priority           | `low`, `normal` or `high`, stored for ordering. It is Tempo's own field and never written to the ticket.                                                                             |
| Idempotency        | Every operation takes a UUID `requestId`. An identical replay returns the original event; the same ID with a different payload is a 409.                                             |
| Optimistic checks  | Reschedule, cancel and reconfirm send `expectedRevision`; settings send `expectedVersion`. A stale value is a 409.                                                                   |
| Horizon            | Future times only, at most 366 days ahead.                                                                                                                                           |

### States

Stored status is `scheduled`, `cancelled` or `superseded` (the last two are
terminal and immutable). Owner-facing state is derived:

- **Scheduled — Not Published**: active, valid, in the future.
- **Due — Awaiting Relay**: active, valid, its time has passed. Call
  `evaluateSchedule()` before acting on it: it rechecks live eligibility,
  including the MP4 hash.
- **Needs Attention**: invalidated. Only an explicit `reconfirmSchedule()`
  (live eligibility passes, the current approval of the same video is
  re-pinned, the quota is rechecked) makes it actionable again.
- **Cancelled**: released by the owner, with a reason.
- **Superseded**: a newer video of the same product was scheduled.

Due is computed from stored data and the current time. Nothing depends on a
browser timer, so schedules survive server and worker restarts.

## Schedule page (Phase C)

Open **Schedule** in the main navigation (`/schedule`). The page has these
parts:

- **Preferences.** The first visit asks for the owner time zone and states
  the default of one video per day across all platforms. Edit preferences
  covers the global and per-platform limits and the weekly publishing
  windows. When a save conflicts, the server lists exactly which schedules
  are affected and why. Saving then requires a confirmation checkbox, after
  which the server marks those schedules Needs Attention, with history.
- **Calendar and agenda.** A month grid of owner days, with an agenda list
  as the alternative. The agenda is the default on screens narrower than
  640 px. Each item shows product, ticket, platform, time and owner zone,
  state and high priority. Selecting one opens its details.
- **Needs Attention, Due — Awaiting Relay and Upcoming.** These lists show
  stored states. Due means only that the time has passed. **Verify now**
  runs the live check (approval and MP4 hash) and reports one of:
  - time reached, but not verified;
  - verified;
  - blocked, which marks the schedule Needs Attention.

  Verify runs only when the owner presses it, never as a side effect of
  loading the page, and there's no background polling.

- **Approved videos.**
  - The list comes from the Approval Inbox's `approved` filter.
  - **Check eligibility** calls `GET /api/approvals/:id`, the live server
    check. Blockers are shown in plain words, for example: approval
    withdrawn, new Vera review, newer Pixel version, changed inputs, MP4
    missing or altered, or missing commercial rights.
  - Only a verified-eligible video gets **Schedule…** and **Add to bulk**.
    Tempo never approves anything.
- **Schedule form.** It's shared by schedule, reschedule and reconfirm:
  - the platform is locked to the approved one;
  - you enter a date, local time and IANA time zone;
  - an explicit UTC-offset choice appears when a DST time happens twice;
  - **Check availability** calls the read-only preview, shows limits,
    windows and open slots, and states that it reserves nothing;
  - a confirmation dialog sends the request, and the server rechecks
    everything.
- **Details.**
  - The detail panel shows the owner-zone and entered times, the pinned
    approval, the invalidation reason with what to do next, and the full
    history.
  - **Reschedule** shows the current time first.
  - **Cancel schedule** requires a reason and a confirmation.
  - **Review and reconfirm** loads the current approval; if blockers
    remain, it lists them and offers no form. Otherwise it requires a "I
    reviewed…" checkbox and a confirmation.
  - Cancelled and superseded schedules have no actions.
- **Bulk.** Up to ten verified videos. **Suggest slots** previews one open
  slot per video. One confirmation sends `/api/schedule/bulk`. Results are
  listed per video ("2 of 3 scheduled — the rest need attention") and never
  summarized as full success unless every item succeeded.

Request IDs: each operation keeps one request ID while its payload is
unchanged. A retry after an uncertain response (no answer from the server)
reuses that ID and can only replay. A changed form, or a definite answer
from the server, starts a new ID. After every mutation the page re-fetches
server state.

Errors are shown as the server's message: 400 validation, 404, 409 (full
day, stale revision, changed approval, duplicate, conflicts) and 503
(database unavailable). A 403 explains that Tempo answers only a local
browser. A network loss says the change may or may not have been saved.

The page loads its data in the browser. Next.js prerenders only a static
shell, so no schedule data or clock is used at build time. `GET
/api/schedule/preferences` answers `{ settings: null }` before the first
save. Before Phase C it returned 404, which browsers report as an error
on every first visit.

## API (Phase B)

All routes:

- use Deskverse's loopback Host, Origin and Fetch-Metadata guard (`handle()`)
  and answer `Cache-Control: no-store`;
- accept JSON only, at most 128 KiB, and reject unknown fields and unknown
  or repeated query parameters;
- return `{ error, message, issues? }` on failure, with no SQL, paths or
  credentials.

Approval eligibility is always the live server-side check; client-supplied
eligibility fields are rejected as unknown.

| Method and path                     | Body or query                                                                                                                                                | Result                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `GET /api/schedule`                 | `status`, `state` (`scheduled`, `due`, `needs_attention`, `cancelled`, `superseded`), `ticketId`, `platform`, `from`, `to` (owner-zone dates), `offset`      | `{ items, hasMore }`, 50 per page, by time then priority. Stored state; no file hashing.               |
| `POST /api/schedule`                | `requestId`, `ticketId`, `productId`, `deliverableId`, `expectedDecisionId`, `platform`, `priority?`, `localDate`, `localTime`, `timeZone`, `offsetMinutes?` | `201 { schedule, event, replayed: false }`; an identical replay is `200` with `replayed: true`.        |
| `GET /api/schedule/:id`             | none                                                                                                                                                         | `{ schedule, history }`                                                                                |
| `POST /api/schedule/:id/reschedule` | `requestId`, `expectedRevision`, time fields, `priority?`                                                                                                    | `{ schedule, event, replayed }`                                                                        |
| `POST /api/schedule/:id/cancel`     | `requestId`, `expectedRevision`, `reason` (1–500 characters)                                                                                                 | `{ schedule, event, replayed }`; the slot is released.                                                 |
| `POST /api/schedule/:id/reconfirm`  | `requestId`, `expectedRevision`, `expectedDecisionId`, optional new time fields                                                                              | `{ schedule, event, replayed }`; the only way out of Needs Attention.                                  |
| `POST /api/schedule/:id/verify`     | no body                                                                                                                                                      | `{ schedule, state, reasons, invalidatedNow }`; live recheck including the MP4 hash. Call at due time. |
| `POST /api/schedule/preview`        | `deliverableId`, `ticketId` and `productId` together, or `platform`; optional time fields; `excludeScheduleId?`; `count` (0–20, default 5)                   | `{ readOnly: true, settings, platform, eligibility, requested, suggestions }`                          |
| `POST /api/schedule/bulk`           | `{ items: [create body, …] }`, 1–10, unique videos and request IDs                                                                                           | `{ results: [{ deliverableId, ok, … }] }`; each item is an independent create.                         |
| `GET /api/schedule/preferences`     | none                                                                                                                                                         | `{ settings }`; `settings` is `null` before the first save.                                            |
| `PUT /api/schedule/preferences`     | `expectedVersion` (`null` first), `ownerTimeZone`, `dailyLimit?`, `platformLimits?`, `windows?`, `acknowledgeConflicts?`                                     | `{ settings, conflicts, invalidated }`                                                                 |

Status codes:

- `400`: invalid input, a time outside the rules, or a DST gap or overlap.
- `403`: not a local request.
- `404`: unknown ID, or a video outside the given ticket and product.
- `409` conflict codes:

| Code                   | Meaning                                             |
| ---------------------- | --------------------------------------------------- |
| `tempo-unconfigured`   | Owner time zone not saved yet                       |
| `not-eligible`         | Video isn't currently approved                      |
| `approval-changed`     | The expected decision isn't the current one         |
| `already-scheduled`    | Video already has an active schedule                |
| `day-full`             | Global or platform limit reached for that owner day |
| `request-reused`       | Same `requestId` with a different payload           |
| `stale-schedule`       | `expectedRevision` is out of date                   |
| `schedule-closed`      | Schedule is cancelled or superseded                 |
| `needs-reconfirmation` | Invalidated schedule must be reconfirmed first      |
| `not-invalidated`      | Reconfirm sent for a schedule that doesn't need it  |
| `zone-changed`         | Owner time zone differs from the schedule's         |
| `stale-settings`       | `expectedVersion` is out of date                    |
| `zone-in-use`          | Owner zone can't change while schedules are active  |
| `preference-conflicts` | New preferences conflict with existing schedules    |

### Replay

An identical replay returns the original history event and the schedule's
current state. Requests that were refused aren't recorded, so retrying a
refused request is evaluated again.

### Preview

Preview runs in a PostgreSQL `READ ONLY` transaction and takes no
scheduling locks. It reports:

- the video's live eligibility and its active schedule, if any;
- the requested time's problem, if any, and both instants for an ambiguous
  DST time;
- deterministic suggestions: at most one per owner day, earliest first, at
  each window start (or the requested or 09:00 owner time when there are no
  windows), skipping full days and DST gaps.

Suggestions are advisory. Every write rechecks under locks.

### Preference conflicts

Future active schedules that no longer fit new windows, or exceed new
daily or platform limits, are listed. For each owner day, schedules are
taken in a fixed order: priority (high, normal, low), then creation time,
then id. A schedule outside the new windows is listed and uses no capacity.
Otherwise it is kept while the day's total and its platform's count are
under their limits, and listed as `over_daily_limit` or
`over_platform_limit` when not. A schedule refused by a platform limit uses
none of the day's total, so a lower-priority video on another platform can
still fit. Schedules already in Needs Attention still count, as they do
when a new schedule's quota is checked, and are listed again but never
marked twice. Loosening preferences later doesn't reactivate a marked
schedule: only reconfirmation does.

Without `acknowledgeConflicts`, the save is refused (409) and nothing
changes. With it, the new preferences and a persistent
`preferences_changed` invalidation of the listed schedules commit together,
with history. Changing the owner time zone is refused while schedules are
active.

### Bulk

Each item runs as its own create transaction, sorted by ticket and then
video, with all checks and locks. Bulk is not atomic: per-item outcomes are
reported, and successful items stay committed.

### File hashing and transactions

Create, reschedule, reconfirm and verify hash the MP4 inside the
transaction while holding the ticket lock. That is about 15 ms for a 0.9 MB
fixture and grows with file size. It keeps the eligibility decision and the
write consistent; the trade-off is briefly serializing that ticket's other
writes. Preview hashes without locks.

## Database (migration `0009_tempo_scheduling`)

- `tempo_settings`: one row (id 1) with owner zone, limits, windows and a
  version.
- `tempo_schedules`: one row per schedule. Partial unique indexes allow one
  active schedule per video and per product. Check constraints verify, with
  PostgreSQL's own time-zone data, that the local time and the owner-zone
  quota date match the UTC instant.
- `tempo_schedule_events`: append-only history. One event per revision, and
  a unique `request_id` for idempotency.
- `approval_decisions` gains a unique key over its pins so a schedule can
  reference the exact decision. No existing row changes.

PostgreSQL enforces:

- History is append-only. Schedules can't be deleted, and nothing can be
  truncated.
- Every schedule change advances its revision by exactly one and has a
  history event. This is checked at commit, by a deferred constraint
  trigger.
- Video, platform and identity are immutable. Approval pins change only
  when a reconfirmation clears an invalidation.
- A new or reconfirmed schedule must pin the video's current (head)
  `approved` decision.
- Cancelled and superseded rows can't change.

## Persistent invalidation

Triggers mark active, valid schedules as invalidated inside the same
transaction as the change. The revision advances and an `invalidated` event
is appended. Reverting the change never clears the mark.

| Change                                                                                                     | Reason                                                 | Scope            |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------- |
| New approval decision (withdrawal, rejection or re-approval) for the video                                 | `approval_changed`                                     | That video       |
| New Pixel version for the product                                                                          | `new_pixel_version`                                    | Older videos     |
| New Vera review for the video                                                                              | `new_vera_review`                                      | That video       |
| Ticket archived                                                                                            | `ticket_archived`                                      | Whole ticket     |
| Ticket title, platform, priority, instructions or publishing preferences changed                           | `ticket_inputs_changed`                                | Whole ticket     |
| Product fields or position changed                                                                         | `product_inputs_changed`                               | That product     |
| Product removed                                                                                            | `product_removed`                                      | That product     |
| Reference or media record added, changed or removed                                                        | `product_references_changed` / `product_media_changed` | That product     |
| Preferences saved with `acknowledgeConflicts` and the schedule no longer fits                              | `preferences_changed`                                  | Listed schedules |
| `evaluateSchedule()` finds the video ineligible (for example a missing or altered MP4) or pins that differ | `eligibility_failed`                                   | That schedule    |

The trigger columns are the inputs of the frozen product snapshot
(`currentProductSnapshots`), so changes that don't affect approval
eligibility, such as marking a ticket Ready or editing its description, are
ignored. Reference changes are matched conservatively.

**Concurrency.** Every application writer of these rows already holds a lock
that Tempo also takes:

- the ticket row, for ticket, product, reference, asset and approval
  changes;
- the per-product Pixel or per-video Vera advisory lock, for new versions.

A schedule commit and an input change are therefore serialized. Under READ
COMMITTED the trigger sees every committed schedule. A writer that bypasses
the application without those locks could race a schedule commit.

**Filesystem.** PostgreSQL can't see MP4 files. A file that is changed and
then restored between two checks is not detected. Live eligibility rehashes
the file on every check and persistently invalidates on a mismatch. Call
`evaluateSchedule()` at due time, and the future Relay must recheck
immediately before use.

## Locking

All operations follow the Approval Inbox order and extend it:

1. advisory `tempo-request:<requestId>`
2. `affiliate_tickets` row `FOR UPDATE`
3. advisory `pixel-deliverable:<productId>`
4. advisory `vera-review:<deliverableId>`
5. `tempo_settings` row `FOR SHARE`
6. advisory `tempo-day:<owner-zone date>` (both days, sorted, when a
   reschedule moves between days)
7. `tempo_schedules` rows `FOR UPDATE`

Quota counts are read after step 6, so requests for the same owner day are
serialized globally across tickets and platforms. Settings changes take `FOR UPDATE` on the settings row, then lock any conflicting schedule rows in id order.

## Verification

`yarn test` covers time zones and rules in `tests/tempo-time.test.ts`:

- Asia/Manila, UTC and America/New_York;
- DST gaps and overlaps;
- day boundaries and windows;
- quotas and states.

`yarn test:db --no-file-parallelism` runs `tests/db/tempo.db.test.ts` on a
scratch database with real Pixel MP4s, Vera reviews and human approvals. It
covers:

- upgrading a restored, populated 0008 backup to 0009 with every existing
  table unchanged;
- exact pins and live eligibility;
- idempotency;
- global and per-platform limits under concurrency;
- DST;
- stale revisions and a concurrent cancel and reschedule;
- rollback;
- a concurrent approval withdrawal;
- edit-and-revert and archive-and-restore invalidation;
- withdrawal and re-approval;
- new Vera and Pixel versions;
- media mismatch;
- append-only enforcement;
- restart;
- format-3 backup and restore with working triggers.

`tests/db/tempo-priority.db.test.ts` checks that rule with seven real
approved videos (six schedules on one owner day, one on the next) of mixed
priority, platform and creation order: high priority kept over earlier
normals, equal priorities decided by
creation time, window and platform refusals using no capacity, exactly the
listed schedules marked with immutable history, the remaining valid
schedules within both limits, unrelated schedules untouched, no double
marking, and no reactivation when preferences loosen.

`tests/db/tempo-api.db.test.ts` exercises every route handler with the
local guards on a scratch database: preferences and conflicts, read-only
preview, create and replay, misuse, global and platform limits, a
concurrent final slot, window boundaries, stale revisions, a concurrent
cancel and reschedule, DST gaps and overlaps (found from the real
calendar), withdrawal and reconfirmation, bulk outcomes and the absence of
any publishing state.

`yarn test` also covers the UI helpers in `tests/schedule-ui.test.ts`: the
month grid, zone formatting, request-ID stability, error wording and
blocker mapping. `E2E_CHANNEL=chromium yarn test:e2e:db` runs
`e2e/tickets-schedule.spec.ts` against four real approved videos (Pixel MP4,
Vera review and human approval) on the scratch E2E server. It covers:

- the empty state and preferences;
- eligible and blocked candidates;
- create with preview;
- the cross-platform daily limit and suggestions;
- an uncertain-response retry without a duplicate;
- preference conflicts and window refusals;
- reconfirmation;
- rescheduling and a stale revision;
- cancellation;
- withdrawal;
- persistent edit-and-revert;
- DST ambiguity;
- bulk partial success;
- a server restart;
- the absence of publishing actions;
- 375 and 360 px keyboard, dark mode and reduced motion;
- tablets at 768×1024 (dark), 820×1180 (light) and 1024×768 (dark): the
  calendar, agenda, details, cancel dialog (Escape restores focus),
  schedule form and preview, bulk selection and preferences all stay inside
  the viewport with no horizontal overflow.

## Upgrading an existing database (0006 → 0009)

A database at `0006_vera_reviews` needs three migrations, which
`yarn db:migrate` applies in one transaction, in this order:

| Migration                          | Depends on                 | Changes to existing data                                                                                                       |
| ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `0007_approval_inbox`              | `vera_reviews`, Pixel      | New `approval_decisions`; a unique pin key on `vera_reviews` that includes its primary key, so existing rows always satisfy it |
| `0008_automatic_campaign_handoffs` | `campaign_runs`, snapshots | Nullable columns and CHECK constraints (existing rows have NULLs, which pass)                                                  |
| `0009_tempo_scheduling`            | `0007`                     | New Tempo tables; triggers on tickets, products, references, assets, Pixel, Vera and decisions; no existing row is rewritten   |

Migrations are matched by their journal timestamp, not their file hash, so
the Prettier reformat of `0000`–`0006` (commit `ed7b680`) doesn't affect
an already migrated database. A database whose migration table holds a
timestamp this checkout doesn't know is refused.

### Three different things

- **A verified backup** proves the backup folder is complete and intact:
  every checksum matches and the dump is readable. It doesn't prove the
  data restores, and it changes nothing.
- **An isolated restore rehearsal** restores that real backup into a
  separate scratch database and a new temporary folder, and optionally
  migrates that copy. It proves the backup can bring Deskverse back, and
  that the upgrade works on your data, without touching the owner database
  or media.
- **The owner migration** changes the owner database's schema in place.
  It can only be undone by restoring the pre-upgrade backup.

### Separate owner authorizations

Each of these is a separate decision by the owner, given explicitly at the
time, in this order. Approval of one is never approval of the next, and an
assistant must not stop the owner's server or run any step without it.

1. **Stop Deskverse.** The owner stops the server (or authorizes stopping
   it) and any worker.
2. **Back up**, verify, copy off WSL, and run the isolated restore
   rehearsal. None of this changes the owner database or media.
3. **Migrate the owner database**, only after steps 1–2 succeeded and the
   copied backup has been verified.

Stop at the first failure, keep everything as it is, and ask for review.

### Step 1: stop Deskverse (owner action)

In the terminal running `yarn dev` (or `yarn start`), press **Ctrl+C** and
wait for the prompt. Stop any `yarn worker:start` terminal the same way.
Don't start anything Deskverse-related until the backup is finished.

### Step 2: offline preflight

The backup tool's own check only recognises a Next.js server started from
the folder it runs in, so from the exported `9d885b1` folder it can't see a
server in `~/claude/deskverse`. Its "no other database connection" check
isn't enough either: the app closes idle connections after 10 seconds, so
a running but idle server holds none. Run this read-only preflight
immediately before the backup, and again before the migration. Save it as
`~/deskverse-preflight.sh` and run `bash ~/deskverse-preflight.sh`. It
reads `DATABASE_URL` from `.env.local` into a shell variable (it needn't be
exported) and never prints it:

```bash
#!/bin/bash
# Deskverse offline preflight: read-only. Prints no passwords or database URLs.
cd ~/claude/deskverse || exit 1
DB_URL=$(sed -nE 's/^DATABASE_URL="?([^"]*)"?$/\1/p' .env.local)
fail=0
check() {
  if [ -n "$2" ]; then echo "STOP  $1"; printf '%s\n' "$2" | cut -c1-120 | sed 's/^/      /'; fail=1
  else echo "ok    $1"; fi
}
[ -n "$DB_URL" ] || check "DATABASE_URL found in .env.local" "missing"
# The [x] brackets stop these patterns from matching the shell that runs them.
check "no Next.js server from any checkout" "$(pgrep -af '[n]ext-server|[n]ext/dist/bin/next|[n]ext (dev|start)')"
check "no yarn dev / yarn start" "$(pgrep -af '[y]arn(\.js)? (dev|start)')"
check "no campaign worker" "$(pgrep -af '[s]cripts/worker/start|[w]orker:start')"
check "no FFmpeg or FFprobe" "$(pgrep -a '^(ffmpeg|ffprobe)$')"
check "nothing listening on 3000 or 3210-3213" "$(ss -ltnH '( sport = :3000 or sport = :3210 or sport = :3211 or sport = :3212 or sport = :3213 )')"
check "no Deskverse process in a checkout or the data folder" "$(
  for p in /proc/[0-9]*; do
    c=$(readlink "$p/cwd" 2>/dev/null) || continue
    case "$c" in "$HOME/claude/deskverse"*|"$HOME/deskverse-0006"*|"$HOME/.local/share/deskverse"*) ;; *) continue;; esac
    cmd=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null)
    if printf '%s' "$cmd" | grep -qE '(^|[ /])(next|next-server|tsx)( |$)|/\.next/|(^|/)ff(mpeg|probe)( |$)|scripts/(worker|db|pixel|vera|campaign|tickets)/'; then
      echo "pid ${p#/proc/}: $cmd"
    fi
  done)"
others=$(PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -X -At -c \
  "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()" 2>&1 | head -1)
check "no other session connected to the owner database" "$([ "$others" = 0 ] || echo "sessions or error: $others")"
unset DB_URL others
if [ "$fail" = 0 ]; then echo "PREFLIGHT PASSED"; else echo "PREFLIGHT FAILED: do not back up or migrate"; exit 1; fi
```

It must end with `PREFLIGHT PASSED`. Every check matters:

| Check                                       | Catches                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| Next.js server from any checkout            | `next dev` / `next start` / `next-server`, whatever folder or port       |
| `yarn dev` / `yarn start`                   | the launcher that would restart a server                                 |
| campaign worker                             | `yarn worker:start` (writes tasks, renders and reviews)                  |
| FFmpeg or FFprobe                           | a render still writing media                                             |
| listening on 3000 or 3210–3213              | the app and the E2E ports                                                |
| Deskverse process in a checkout or the data | Turbopack workers, `tsx` scripts and anything working in the data folder |
| other database sessions                     | any other client of the owner database                                   |

If a check says STOP, stop that process yourself the normal way (Ctrl+C in
its terminal) and run the preflight again. Don't kill processes you don't
recognise: ask first.

### Step 3: back up with the 0006-era tool

> **Historical (DV-007B3):** this workaround is no longer needed. Plain
> `yarn db:backup` now works when the database is behind the code (its
> applied migrations are an exact prefix of the code's journal) and records
> the database's own level. See [Migrating your database to 0010 and
> 0011](database-architecture.md#migrating-your-database-to-0010-and-0011).
> The step is kept as the record of how the 0009 migration was done.

At the time, `yarn db:backup` refused a database whose schema isn't current.
Use commit `9d885b1`: the last commit whose newest migration is `0006`. Its
backup code is identical to `ed7b680`'s (the only difference between them
is ticket-upload MP4 validation, which backups don't use), and it writes
backup format 3, which today's code restores. Export it, so your checkout
is untouched:

```bash
cd ~/claude/deskverse
mkdir ~/deskverse-0006 && git archive 9d885b1 | tar -x -C ~/deskverse-0006
ln -s "$PWD/node_modules" ~/deskverse-0006/node_modules
ln -s "$PWD/.env.local" ~/deskverse-0006/.env.local
bash ~/deskverse-preflight.sh && cd ~/deskverse-0006 &&
  node_modules/.bin/tsx --import ./scripts/server-only-hook.mjs scripts/db/backup.ts --out ~/deskverse-backups
```

The backup covers the database (`pg_dump`), every registered ticket
attachment and ticket video (checksums checked while copying), and Pixel
Studio's jobs, including completed videos. It leaves out `work/` scratch
folders, unfinished uploads and files with no record. It writes
`<name>.partial` first and renames it only when complete and verified.

### Step 4: verify the backup

```bash
cd ~/deskverse-0006
node_modules/.bin/tsx --import ./scripts/server-only-hook.mjs scripts/db/verify-backup.ts ~/deskverse-backups/deskverse-backup-<UTC time>
```

It must print `Backup is intact`.

### Step 5: copy the backup off WSL

A backup inside the WSL disk is lost with that disk. Copy it as a tar
archive (which keeps permissions) to another drive, such as an external or
second disk mounted under `/mnt/`, then verify the copy itself:

```bash
B=deskverse-backup-<UTC time>; DEST=/mnt/<drive>/DeskverseBackups
mkdir -p "$DEST" && tar -C ~/deskverse-backups -cf "$DEST/$B.tar" "$B"
(cd "$DEST" && sha256sum "$B.tar" > "$B.tar.sha256" && sha256sum -c "$B.tar.sha256")
mkdir -m 700 /tmp/deskverse-copycheck && tar -C /tmp/deskverse-copycheck -xf "$DEST/$B.tar"
cd ~/claude/deskverse && yarn db:backup:verify /tmp/deskverse-copycheck/$B
```

Never copy a `.partial` folder.

### Step 6: isolated restore rehearsal

Restore the real backup into a new scratch database owned by the test role
and a new temporary folder (restore refuses anything that isn't empty),
then migrate that copy:

```bash
cd ~/claude/deskverse
T=$(sed -nE 's/^DATABASE_TEST_URL="?([^"]*)"?$/\1/p' .env.local)
R="${T%/*}/deskverse_test_restorecheck"   # same server and test role, a new database
case "$R" in
  postgres*://*/deskverse_test_restorecheck) echo "target: deskverse_test_restorecheck" ;;
  *) echo "STOP: DATABASE_TEST_URL is missing or unexpected"; R= ;;
esac
[ -n "$R" ] && psql "$T" -X -q -c 'CREATE DATABASE deskverse_test_restorecheck' &&
  DATABASE_TEST_URL="$R" yarn db:restore ~/deskverse-backups/deskverse-backup-<UTC time> \
    --target DATABASE_TEST_URL --data-dir /tmp/deskverse-restorecheck &&
  DATABASE_URL="$R" yarn db:migrate &&   # rehearses the upgrade on the copy only
  DATABASE_URL="$R" yarn db:check
unset T R
```

Every command names the database it uses: it must be
`deskverse_test_restorecheck`, never `deskverse`. The guard stops before
anything runs if the test URL is missing, so an empty value can never fall
back to the owner database.

The restore must report schema `0006_vera_reviews` and the same row
counts as the backup. (`${T%/*}` assumes the URL has no `?…` options.)
Keep the rehearsal database until the owner migration is accepted, then
drop it.

### Step 7: migrate the owner database (separate authorization)

Only with the owner's explicit go-ahead, and only after
`bash ~/deskverse-preflight.sh` passes again:

```bash
cd ~/claude/deskverse
yarn db:check      # "the schema needs updating"
yarn db:migrate    # Applied 3: 0007_approval_inbox, 0008_automatic_campaign_handoffs, 0009_tempo_scheduling
yarn db:migrate    # Already up to date (0009_tempo_scheduling)
yarn db:check      # "the schema is up to date"
yarn db:backup --out ~/deskverse-backups   # first post-upgrade backup, with today's code
```

Verification queries, run with `psql "$DB_URL"` (load `DB_URL` as in the preflight; never paste the URL itself):

```sql
SELECT
  count(*),
  max(created_at)
FROM
  drizzle.__drizzle_migrations;

-- 10, 1795837654538
SELECT
  to_regclass ('public.tempo_schedules'),
  to_regclass ('public.approval_decisions');

SELECT
  count(*)
FROM
  pg_trigger
WHERE
  NOT tgisinternal
  AND (
    tgname LIKE 'tempo_%'
    OR tgname LIKE 'approval_%'
  );

-- 16
SELECT
  (
    SELECT
      count(*)
    FROM
      tempo_settings
  ) AS settings,
  (
    SELECT
      count(*)
    FROM
      tempo_schedules
  ) AS schedules;

-- 0, 0
SELECT
  count(*)
FROM
  affiliate_tickets;

-- same as before the upgrade
```

### Step 8: start Deskverse again

```bash
cd ~/claude/deskverse && yarn dev     # binds 127.0.0.1 only
ss -ltn 'sport = :3000'               # must show 127.0.0.1:3000, never *:3000
```

The first Pixel Studio request after a start runs draft cleanup (drafts
untouched for a day; folders with unreadable metadata are kept).

### Rollback, recovery and interrupted operations

There are no down migrations.

- **Migration fails or is interrupted:** it runs in one transaction under
  an advisory lock, so the schema stays at `0006`. Run `yarn db:check`, fix
  the cause and run it again.
- **Undo a successful migration:** restore the pre-upgrade backup into a
  new, empty database and a new data folder (restore never overwrites),
  point `DATABASE_URL` and `DESKVERSE_DATA_DIR` at them, and run the
  `0006`-era code (`9d885b1`):

  ```bash
  sudo -u postgres createdb -O deskverse_app deskverse_pre_tempo
  # Set DATABASE_URL in .env.local to the deskverse_pre_tempo database, then:
  yarn db:restore ~/deskverse-backups/deskverse-backup-<UTC time> --target DATABASE_URL --data-dir ~/.local/share/deskverse-pre-tempo
  ```

- **Backup interrupted:** only `<name>.partial` exists. Never use it;
  delete it and run Step 3 again.
- **Restore interrupted:** the database is restored in one transaction,
  but media copying may be incomplete. Discard both the target database
  and the folder, and restore again into new, empty ones.
- **Copy off WSL interrupted:** delete the incomplete `.tar` and repeat
  Step 5; the checksum and the extracted verification catch a partial copy.

**Rehearsed (DV-007A Phase D)** on a disposable copy of a real `0006`
database (read-only `pg_dump` into a scratch database, with a copy of its
media):

- the copy matched the original's fingerprint and migration rows;
- today's backup refused it, and the `9d885b1` backup succeeded and
  verified;
- migrating applied exactly the three migrations, and a second run did
  nothing;
- every pre-existing table kept its row count, and the ticket tables kept
  identical contents;
- a ticket edit works with the new triggers;
- a post-upgrade backup with today's code succeeded and verified;
- restoring the pre-upgrade backup into a fresh database gave `0006` with
  identical rows and identical ticket media.

## Owner database

Phases A–D change no owner data. Don't run `yarn db:migrate` on the owner
database until Steps 1–6 above have passed and the owner has authorized
Step 7.
