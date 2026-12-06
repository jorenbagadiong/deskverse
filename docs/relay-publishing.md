# Relay publishing (DV-007B1–B3, mock-first)

Relay prepares verified export packages for approved, scheduled videos and
tracks what happens to them. DV-007B1 is **mock-first**: the only channels
are three simulated demo channels, nothing is ever uploaded or published,
and a simulated result is always labelled **SIMULATED — NOT ACTUALLY
PUBLISHED**.

## Guarantees

- **No social network is contacted.** Relay has no OAuth, no credentials,
  no upload code and no browser automation. Tests fail if any request
  leaves 127.0.0.1 or reaches a TikTok, YouTube, Google or Meta domain.
- **No real "published" state exists.** The database allows only
  `prepared`, `exported`, `simulated`, `needs_attention` and `retracted`.
  A retracted simulation reads **SIMULATED POST RETRACTED — NOTHING WAS
  EVER PUBLISHED**.
- **Mock can't become real.** `channel_mode` must be `'mock'` and
  `is_demo` must match it (database checks), and both are immutable. A real
  channel needs a new migration and a separately authorized connection
  flow; changing a label or a flag can't do it.
- **Demo only writes.** Every write (post texts, packages, export,
  simulation, retraction, rebuild) requires Relay demo mode, which fails closed unless:
  `DESKVERSE_RELAY_DEMO=1`; the app's database is a guarded test database
  (`deskverse_test` or `deskverse_test_*`, a role containing "test"); and
  `DESKVERSE_DATA_DIR` is inside the system temp folder. On the owner's
  normal server Relay is read-only and creates no demo records.
- **Demo data is labelled.** Every publication row has `is_demo = true`
  and every package manifest says `"demo": true`, so no simulated record
  can count as a real post later.

## Channels

| Channel                        | Synthetic id           | Status                       |
| ------------------------------ | ---------------------- | ---------------------------- |
| TikTok — Demo Channel          | `demo-tiktok`          | MOCK ACCOUNT — NOT CONNECTED |
| YouTube Shorts — Demo Channel  | `demo-youtube-shorts`  | MOCK ACCOUNT — NOT CONNECTED |
| Instagram Reels — Demo Channel | `demo-instagram-reels` | MOCK ACCOUNT — NOT CONNECTED |

Channels live in code (`src/lib/relay/channels.ts`), not the database:
provider, synthetic account id, display name, connection mode (`mock`),
connection status (`not_connected`), capabilities and publishing method
(`simulation`). There are no handles, profile URLs or tokens.

## Workflow

Approved video → Tempo schedule (active, valid) → **Prepare package**
(early preparation before the scheduled time is allowed; it is never
permission to publish) → **Preview** → **Export** (local downloads) →
**Simulate publishing** (demo channel only) → history.

| Status            | Meaning                                                              | Set by                                                                 |
| ----------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `prepared`        | Package built and verified                                           | Owner (Prepare)                                                        |
| `exported`        | Package downloaded or opened locally — **not published**             | Owner (Export)                                                         |
| `simulated`       | Mock adapter ran: **SIMULATED — NOT ACTUALLY PUBLISHED**             | Owner (Simulate), demo channels only                                   |
| `needs_attention` | Something changed; export and simulation are blocked                 | Tempo trigger, a failed check, or an unrecoverable rebuild (see below) |
| `retracted`       | The owner ended this package (**final**); nothing was ever published | Owner (Retract), with a reason                                         |

`simulated`, `needs_attention` and `retracted` are final, except that a
simulated package can still be retracted. A flagged package never
becomes valid again, even if the cause is reverted: prepare a new one.
Reasons for `needs_attention` now also include `package_unrecoverable`
(files lost and can't be rebuilt exactly).

## Mock publishing workflow (DV-007B2)

1. Choose a schedule under **Ready to prepare**, review the post text and
   save it, then **Prepare package**.
2. Review the package (video, channel, caption and disclosure, frozen link,
   schedule, integrity) and **Export package** to download its files.
3. **Review and simulate…** opens a confirmation dialog that shows exactly
   what the server re-checks: the video version and checksum, the demo
   channel (MOCK ACCOUNT — NOT CONNECTED), the scheduled time in the owner
   zone, the live approval status, package verification, the post-text
   version and disclosure, and the frozen affiliate link. If a check would
   fail, the dialog says so and recording is disabled.
4. Tick **I completed the simulated posting step for this DEMO channel**
   (required; the server refuses `confirmed` other than `true`), optionally
   add demo notes (plain text, ≤ 500 characters, no links), then **Record
   simulated outcome**.
5. The result reads **SIMULATED — NOT ACTUALLY PUBLISHED** with the demo
   channel, the synthetic `DEMO-SIM-…` reference, the time and the notes.
   The `simulated` event is the single completion record; its details hold
   the owner confirmation, the notes and "synthetic demo evidence; not
   proof of a post".

**Failure and retry.** A demo switch in the dialog makes the mock step
fail (HTTP 502 `simulation-failed`). From DV-007B3 the failed attempt is
**persisted** (see below): the package stays `exported` at the same
revision, the failure appears in its timeline, and the owner can retry. A
lost response keeps its request ID, so a retry can only replay the
recorded outcome; the page also reloads the package and shows what was
saved. A second completion, a stale revision or a package that needs
attention is refused (409).

**Dashboard.** Counts for Ready to prepare, Packages prepared, Exported,
Simulated, Needs Attention and Retracted; one queue per status (with the
demo channel and any attention reason); and Recent activity (the last 20
status events, failed attempts and rebuilds, newest first, with a link to
the history page).

**Read-only readiness.** The package view uses the same rule as the locked
checks (`attentionReasonFor`) to show whether the next export, simulation
or check would flag the package — without recording anything.

## Failed attempts: the log (DV-007B3)

`relay_publication_log` (migration `0011_relay_history_recovery`) is an
append-only table beside `relay_publication_events`; the events table, its
one-event-per-revision rule and the revision semantics are unchanged.

| Column                       | Notes                                                              |
| ---------------------------- | ------------------------------------------------------------------ |
| `kind`                       | `simulation_failed`, `package_rebuilt` or `package_rebuild_failed` |
| `code`, `message`            | Short machine code; plain message of 1–500 characters              |
| `details`                    | JSON object, at most 8 192 bytes                                   |
| `request_id`, `request_hash` | Unique request ID (both set or both null); the payload hash        |

The table can't be updated, deleted or truncated (triggers). A failed
simulation is recorded in its own committed transaction, then reported as
HTTP 502. Repeating the **same request** replays the logged failure
without a second entry; the **same request ID with a different payload**
(or another operation) is refused with 409 `request-reused`. Retrying with
a new request ID is allowed and may succeed.

## Retraction (DV-007B3)

**Retract package…** ends a package that was prepared, exported or
simulated. It is refused for a package that needs attention or is already
retracted. The dialog requires a reason (plain text, 1–500 characters, no
links) and an explicit confirmation (the server refuses `confirmed` other
than `true`), and runs under the same locks and request-ID rules as the
other writes. The `retracted` event records the reason.

- A retracted simulation keeps its `DEMO-SIM-…` reference and reads
  **SIMULATED POST RETRACTED — NOTHING WAS EVER PUBLISHED**; anything else
  reads **Retracted — nothing was published**.
- It is final: no export, simulation or integrity check afterwards.
- It does **not** touch the Tempo schedule.
- File downloads are refused (409 `package-retracted`); the files may stay
  on disk.
- Retracting never contacts a social network: nothing was ever published.

## Rebuilding package files (DV-007B3)

Package files are derived data and aren't in backups, so after a restore
they are missing. A rebuild is **byte-identical or nothing**:

1. The manifest is a pure function of its inputs (`src/lib/relay/manifest.ts`).
   Since B3, preparing a package records the inputs that can't be derived
   from pinned rows (`preparedAt`, owner time zone, quota date) in the
   `prepared` event. Packages prepared before that (B2-era demo rows)
   have no record and can't be rebuilt.
2. Every pin must verify: the Pixel MP4's SHA-256, the Vera review
   checksum, the approval decision, the post-text checksum and the
   schedule revision.
3. The rebuilt manifest must reproduce the stored `package_sha256` exactly.
   The build happens in `<id>.partial`; the old folder is replaced only
   after the checksum matches.

**Success:** a `package_rebuilt` log entry, status and revision unchanged.
**Failure:** a `package_rebuild_failed` log entry. An open package
(prepared or exported) moves to `needs_attention` with reason
`package_unrecoverable` through the normal event path; simulated and
retracted packages are never moved, only logged. A package that already
needs attention is not rebuilt.

Entry points (demo mode only; the same guard as every write):

- The **Rebuild package** button on a package whose files are missing.
- `yarn relay:rebuild` — a dry run by default that lists what would be
  rebuilt, left alone or unrecoverable; `yarn relay:rebuild --apply`
  rebuilds. It exits 1 if any package couldn't be rebuilt.
- `yarn db:backup:verify` reports, for Relay, how many packages a backup
  contains and how many are rebuildable or not (and why).

## History views (read-only)

`/relay/history` lists every package, newest first, with filters for
status, channel, platform, the date range it was prepared in (UTC dates,
inclusive) and a text search over the ticket number (`AFT-0007`), ticket
title and product. It paginates 20 at a time like the Approval Inbox.
Each package expands to **one merged timeline** of status events and log
entries (newest first): a label, the time, the first eight characters of
the request ID, and any reason or message. The page has no write buttons.
At migration 0009 it says "Publishing isn't set up on this database yet";
at 0010 it shows status events only.

## Safety checks

Prepare, export and simulate all run under the same locks as Tempo
(request lock → ticket row → Pixel and Vera advisory locks → schedule row →
publication row) and re-check, live:

- the schedule is active, not invalidated and still at the pinned revision;
- `approvalEligibility()` (current decision, latest Vera review and QA,
  MP4 checksum, rights, affiliate link) and that the current decision is the
  pinned one;
- every package file against its manifest checksum.

A failed check on an existing package is committed as Needs Attention
first, then the request is refused (409). Separately, any change to a
schedule's revision — reschedule, reconfirmation, invalidation (approval
withdrawn, new Vera review, new Pixel version, edits), cancellation or
supersession — marks its open packages Needs Attention in the same
transaction (database trigger). Files are served only for packages that
aren't flagged, after re-verifying every checksum.

## Packages

`<data folder>/relay/packages/<publication id>/`:

| File              | Content                                                                  |
| ----------------- | ------------------------------------------------------------------------ |
| `video.mp4`       | Byte copy of the exact approved Pixel MP4 (SHA-256 equals the pin)       |
| `post.txt`        | The owner-reviewed post-text version                                     |
| `manifest.json`   | Pins, frozen affiliate URL, link placement, `demo: true`, file checksums |
| `manifest.sha256` | `<hex>  manifest.json`                                                   |

The manifest pins the ticket and product, the deliverable version and
SHA-256, the Vera review version and checksum, the approval decision, the
Tempo schedule and revision, the platform and channel, the post-text
version and checksum, and the frozen affiliate destination. Packages are
written to `<id>.partial`, verified, then renamed; folders are mode 700,
files 600; only the four fixed names are ever served; symlinks are refused.

## Post text

A deterministic template (no AI, no invented claims) the owner edits and
saves:

```
Discover the <product name>.

#ad — I may earn a commission when you purchase through my link.

See the product link in the location indicated for this platform.
```

Saving creates an immutable version. Validation requires a clear
disclosure (`#ad`, `Ad:`, "advertisement", "sponsored" or "paid
partnership"), plain text, the platform's documented length limits
(TikTok 2 200, Instagram 2 200 and 30 hashtags, YouTube 5 000 with a first
line of ≤ 100 characters used as the title and no `<` `>`), and allows a
URL only if it is exactly the frozen affiliate destination. Link placement
guidance is separate from the link: YouTube Shorts description links
aren't clickable (verified, YouTube Help); TikTok and Instagram caption
behaviour wasn't verified and is labelled so.

## Database (migrations `0010_relay_publications`, `0011_relay_history_recovery`)

- `relay_post_texts`: append-only versions per video and platform.
- `relay_publications`: one row per package, pinned through composite
  foreign keys to the Tempo schedule (new key
  `tempo_schedules_relay_pin_unique`), the Vera review, the approval
  decision and the post-text version. One open package per schedule; one
  simulation per schedule; unique simulation references `DEMO-SIM-<uuid>`.
- `relay_publication_events`: append-only history, one event per revision
  (checked at commit), request IDs for idempotent replay.
- `relay_publication_log` (0011): see above.
- Guards refuse deletion, pin changes, reclassification and backward
  status moves. **0011** widens the status, event-kind and attention-reason
  checks (`retracted`, `package_unrecoverable`), lets a retracted package
  keep its simulation reference, and replaces the publication and history
  guard functions: `retracted` is final, a `needs_attention` package never
  changes, and the history guard maps each status to its one matching event
  kind (failing closed for anything unknown). It rewrites no existing row.
- The owner database stays at 0009 until the owner separately authorizes
  the migration to 0010 and 0011 (runbook: [Migrating your database to
  0010 and 0011](database-architecture.md#migrating-your-database-to-0010-and-0011)).

Backups: all four tables are included in format-3 backups through the
PostgreSQL dump (format unchanged), and a 0010 backup still restores.
Package files are derived and aren't backed up; after a restore they show
as missing and are rebuilt as described above.

## Running the demo

```bash
yarn build        # once
yarn relay:demo   # fresh scratch database + temp media, three DEMO videos
# open http://127.0.0.1:3220/relay ; Ctrl+C stops and removes everything
```

`relay:demo` refuses to start unless `DATABASE_TEST_URL` is a guarded test
database distinct from the owner's `DATABASE_URL` database and role. The
owner's database URL is never given to the demo app.

## API (local-only guard on every route)

| Route                                         | Purpose                                                   |
| --------------------------------------------- | --------------------------------------------------------- |
| `GET /api/relay`                              | Mode, channels, Ready to Prepare, recent packages         |
| `GET /api/relay/candidates/:scheduleId`       | Live eligibility, frozen link, template, latest post text |
| `POST /api/relay/post-texts`                  | Save a post-text version (demo)                           |
| `POST /api/relay/publications`                | Prepare a package (demo)                                  |
| `GET /api/relay/publications/:id`             | Package, integrity, files, merged timeline, rebuild state |
| `GET /api/relay/history`                      | Filtered, paginated package list (read-only)              |
| `POST /api/relay/publications/:id/retract`    | Retract with a reason and confirmation (demo)             |
| `POST /api/relay/publications/:id/rebuild`    | Rebuild missing package files, byte-identical (demo)      |
| `POST /api/relay/publications/:id/export`     | Record an export (demo)                                   |
| `POST /api/relay/publications/:id/simulate`   | Mock adapter (demo)                                       |
| `POST /api/relay/publications/:id/check`      | Explicit integrity check (demo)                           |
| `GET /api/relay/publications/:id/files/:file` | One of the four package files                             |

## Adapter boundary

`src/server/relay/adapter.ts` defines `PublishingAdapter` (mode, provider,
`publish(verifiedPackage)`). Only `MockPublishingAdapter` exists: it does
no I/O and returns a synthetic reference. A real adapter needs its own
security, OAuth, permission, platform-review and production-publishing
approval, and platforms differ (TikTok requires an audit before public
posts; Instagram requires Meta app review; YouTube's rules changed in
November 2026).

## Next

- **Pending the owner's authorization:** migrating the owner's database
  (still at 0009) to 0010 and 0011. Nothing has been run against it.
- **Later, separately authorized:** real accounts. Manual confirmation of a
  real post with genuine evidence (post URL) as a different record type for
  a non-mock channel, including recording a post that exists after an
  approval was withdrawn (flagged for corrective action). Mock records can
  never be converted into it.
