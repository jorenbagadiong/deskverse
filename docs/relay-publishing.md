# Relay publishing (DV-007B1–B2, mock-first)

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
  `prepared`, `exported`, `simulated` and `needs_attention`.
- **Mock can't become real.** `channel_mode` must be `'mock'` and
  `is_demo` must match it (database checks), and both are immutable. A real
  channel needs a new migration and a separately authorized connection
  flow; changing a label or a flag can't do it.
- **Demo only writes.** Every write (post texts, packages, export,
  simulation) requires Relay demo mode, which fails closed unless:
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

| Status            | Meaning                                                  | Set by                                      |
| ----------------- | -------------------------------------------------------- | ------------------------------------------- |
| `prepared`        | Package built and verified                               | Owner (Prepare)                             |
| `exported`        | Package downloaded or opened locally — **not published** | Owner (Export)                              |
| `simulated`       | Mock adapter ran: **SIMULATED — NOT ACTUALLY PUBLISHED** | Owner (Simulate), demo channels only        |
| `needs_attention` | Something changed; export and simulation are blocked     | Tempo trigger or a failed check (see below) |

`simulated` and `needs_attention` are final. A flagged package never
becomes valid again, even if the cause is reverted: prepare a new one.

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

**Failure and retry.** A demo switch in the dialog makes the mock step fail
(HTTP 502 `simulation-failed`): the transaction rolls back, nothing is
recorded, the package stays exported, and the owner can retry. A lost
response keeps its request ID, so a retry can only replay the recorded
outcome; the page also reloads the package and shows what was saved. A
second completion, a stale revision or a package that needs attention is
refused (409). Failed attempts aren't persisted in B2 (the event kinds
don't include one); a `simulation_failed` event would need a new
migration (proposed for DV-007B3).

**Dashboard.** Counts for Ready to prepare, Packages prepared, Exported,
Simulated and Needs Attention; one queue per status (with the demo
channel and any attention reason); and Recent activity (last 20 events).

**Read-only readiness.** The package view uses the same rule as the locked
checks (`attentionReasonFor`) to show whether the next export, simulation
or check would flag the package — without recording anything.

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

## Database (migration `0010_relay_publications`)

- `relay_post_texts`: append-only versions per video and platform.
- `relay_publications`: one row per package, pinned through composite
  foreign keys to the Tempo schedule (new key
  `tempo_schedules_relay_pin_unique`), the Vera review, the approval
  decision and the post-text version. One open package per schedule; one
  simulation per schedule; unique simulation references `DEMO-SIM-<uuid>`.
- `relay_publication_events`: append-only history, one event per revision
  (checked at commit), request IDs for idempotent replay.
- Guards refuse deletion, pin changes, reclassification and backward
  status moves. The owner database stays at 0009 until the owner
  separately authorizes this migration.

Backups: the three tables are included in format-3 backups through the
PostgreSQL dump (format unchanged). Package files are derived and aren't
backed up; after a restore they show as missing (rebuilding is DV-007B3).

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
| `GET /api/relay/publications/:id`             | Package, integrity, files, history                        |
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

- **DV-007B3:** publication history views, persisted failed attempts
  (`simulation_failed`, needs a migration), retraction and package
  rebuilding after a restore.
- **Later, separately authorized:** manual confirmation of a real post
  with genuine evidence (post URL) as a different record type for a
  non-mock channel, including recording a post that exists after an
  approval was withdrawn (flagged for corrective action). Mock records can
  never be converted into it.
