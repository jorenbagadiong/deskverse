# Relay publishing (DV-007B1, mock-first)

Relay prepares verified export packages for approved, scheduled videos and
tracks what happens to them. DV-007B1 is **mock-first**: the only channels
are three simulated demo channels, nothing is ever uploaded or published,
and a simulated result is always labelled **Simulated — Not Actually
Published**.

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
| `simulated`       | Mock adapter ran: **Simulated — Not Actually Published** | Owner (Simulate), demo channels only        |
| `needs_attention` | Something changed; export and simulation are blocked     | Tempo trigger or a failed check (see below) |

`simulated` and `needs_attention` are final. A flagged package never
becomes valid again, even if the cause is reverted: prepare a new one.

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

- **DV-007B2:** manual export and truthful manual confirmation with
  evidence (post URL), including recording a real post that exists after
  an approval was withdrawn, flagged for corrective action.
- **DV-007B3:** publication history, retraction and package rebuilding
  after a restore.
