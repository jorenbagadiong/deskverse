# Claude + Higgsfield video workflow

**Status:** Phase 1 implemented (picks, shot list, AI label rules). Phase 2
(owner video upload, Pixel finishing, Vera checks, campaign pause) is next.

Deskverse stays local-first. The owner uses Claude and Higgsfield by hand,
with their own subscriptions; there is no API link to either service, and
Deskverse never asks for account passwords.

## The daily flow

| Step | Who                | What happens                                                                                                                                                    |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Trend scan + Scout | The trend scan (Claude, by hand) lists Shopee / TikTok Shop products as JSON. `yarn scout:picks` screens and ranks them: 10 picks on weekdays, 20 on Saturdays. |
| 2    | Owner              | Approves picks and adds each product's affiliate link to a ticket (never account credentials).                                                                  |
| 3    | Quill              | Writes the hook, script, captions, hashtags and a Higgsfield shot list (one shot prompt per scene).                                                             |
| 4    | Owner              | Approves the script, makes the video in Higgsfield and uploads the MP4. The campaign waits for the upload.                                                      |
| 5    | Pixel              | Adds subtitles, the #ad disclosure and the AI-generated label to the uploaded video.                                                                            |
| 6    | Vera               | Checks the finished video.                                                                                                                                      |
| 7    | Owner              | Final approval in the Approval Inbox.                                                                                                                           |
| 8    | Tempo + Relay      | Tempo schedules; Relay prepares the TikTok and Shopee Video posts with the affiliate link and the AI label.                                                     |

## Step 1: picks (`src/lib/scout/picks.ts`)

Scout still never browses: Shopee and TikTok Shop need JavaScript, logins
and bot checks. The trend scan produces a JSON array; `yarn scout:picks
<file> [--date YYYY-MM-DD]` reads it and prints the day's picks, a
reserve list and the products that aren't eligible, with reasons.

Rules:

- Market Philippines, price PHP 100–1,000.
- Only products with an affiliate program.
- Shopee: only products whose seller offers **Commission Xtra**. Shopee
  Video pays 0% base commission without it.
- About 80% home & kitchen gadgets (kitchen hacks, small-space storage,
  cleaning gadgets, money-saving / rainy-season items; pets as a side
  niche) and 20% big outside trends, which are flagged.
- Score (0–100): units sold (log scale, 50), top-seller rank (25),
  commission rate (25). Unknown signals score 0.

Settings (`.env.local`, see `src/server/scout/picks-config.ts`):

| Variable                        | Default     |
| ------------------------------- | ----------- |
| `DESKVERSE_PICKS_WEEKDAY`       | 10          |
| `DESKVERSE_PICKS_SATURDAY`      | 20          |
| `DESKVERSE_PICKS_SUNDAY`        | 10          |
| `DESKVERSE_PICKS_NICHE_PERCENT` | 80          |
| `DESKVERSE_PICKS_MIN_PRICE_PHP` | 100         |
| `DESKVERSE_PICKS_MAX_PRICE_PHP` | 1000        |
| `DESKVERSE_PICKS_TIMEZONE`      | Asia/Manila |

Trend scan format: see [`examples/trend-scan.example.json`](examples/trend-scan.example.json).
Each product needs `name`, `source` (`shopee` or `tiktok_shop`) and
`pricePhp`; `angle` is one of `kitchen_hacks`, `small_space_storage`,
`cleaning_gadgets`, `money_saving`, `pets`, or `null` for an outside
trend; `affiliate` has `available`, `commissionXtra` and `ratePercent`;
`signals` has `sold` and `rank`.

### Top picks in the office

Click **Scout** in the office (or in the Team list), then **Top picks** on
the status card. A modal shows today's picks as a table, a reserve list and
the products that aren't eligible. **Load trend scan** in the modal picks a
JSON file and saves it as the latest scan (`<data folder>/trend-scans/latest.json`);
`yarn scout:picks <file> --save` does the same from the terminal. Picks are
ranked when the modal opens, so the count always matches today. API:
`GET` / `PUT /api/scout/picks` (this computer only).

### Approving a pick (no Tickets page)

Each pick has **Approve** and **Skip**. Approve asks for your affiliate
link, then creates the Affiliate Ticket for you: title and product name
from the pick, your affiliate link, the listing as a reference, and price,
shop, angle and commission in the notes. Approving the same pick again
returns the same ticket. Skip can be undone. Decisions are kept in
`<data folder>/trend-scans/decisions.json`; API: `POST
/api/scout/picks/decisions`. The Tickets link is gone from the menu
(`/tickets` still works). Starting Scout's research from the approval is
the next step.

### Product details for Shopee and TikTok Shop picks

Scout can't read Shopee or TikTok Shop product pages: they only show the
product with JavaScript, behind bot checks, and Scout never runs
JavaScript or searches the web. (A Shopee pick's link is the Shopee
Affiliate offer page, which is JavaScript-only too.) So Approve also asks
for the **product details from the shop page**: open the product in the
app or website, copy the title, the Specifications and the Description,
and paste them. Lines like `Capacity: 300ml` become facts (copied
specification rows `Label<TAB>value` and bulleted lines are tidied into
that form); Quill needs at least 2.

The text is kept in the product's notes after the line `--- Product
details pasted from the shop listing ---` (at most 4,000 characters), so it
is frozen in the run snapshot like the rest of the product and needs no
new column. Scout reads it first, as a plain-text **seller listing** source
("Pasted from the shop listing"), then still tries the reference links.
See `src/lib/scout/listing-text.ts`.

The trend scan can read these details for you: from a Shopee pick's
Shopee Affiliate offer page, **View Product** leads to the
`shopee.ph/product/<shop>/<item>` page, which opens normally in the
owner's signed-in Chrome. The scan writes them to each product's
`details` field (one `Label: value` per line, at most 8,000 characters),
and Approve fills the field in, so the owner only checks it. If the owner
leaves the field empty, Approve uses the scan's details.

When Scout (or Quill) already stopped, the pick shows **Add product
details**: paste them there and Scout researches again, then Quill.

### Shopee, TikTok Shop or both

TikTok only links products sold on TikTok Shop, and Shopee Video only
Shopee products, so a product sold on both shops can earn from one video
twice. The trend scan checks the other shop for each product (same look
only) and writes what it found to `alsoOn`, for example
`[{ "source": "tiktok_shop", "url": "https://…" }]`. Top picks shows a
**Both shops** badge, filters by **Both shops / Shopee only / TikTok Shop
only**, and adds 10 to the score of a both-shops product, so it ranks
first (`shopGroup`, `BOTH_SHOPS_BONUS` in `src/lib/scout/picks.ts`).

## After Approve: the work starts by itself (`src/server/scout/picks-pipeline.ts`)

Approving a pick creates its ticket, then `advanceApprovedPicks` moves it on:

1. The ticket is marked **Ready** (same checks as the Tickets page).
2. **Scout** starts researching from the pick's product page
   (`scout-research-v1`). Needs `DESKVERSE_SCOUT_RETRIEVAL=on`; a pick
   without a product URL waits ("no product page to research").
3. When Scout's report is in (verified, `complete`), **Quill** starts
   (`quill-script-v1`) from it.
4. When Quill is done, the pick says **Script ready**.

It runs on the worker's loop (every 5 s, `yarn worker:start`) and when the
Top picks window loads (it refreshes every 5 s while open). Request ids
come from the ticket and report, so it never starts a run twice. Stopped
runs are shown with their reason. When the product changes after Scout or
Quill stopped (for example **Add product details**), the ticket's version
moves past the stopped run's and the research starts again, once per
version; nothing restarts while the product is unchanged.

## Quill's Latest script window

Quill's status card in the office has **Latest script**: the ten newest
scripts (`GET /api/quill/latest`), with the hook, scenes and voiceover,
and the Higgsfield shot list with Copy buttons.

## Uploading your Higgsfield video (step 4)

In Quill's **Latest script** window, **Upload MP4** stores the video on
the pick's ticket, like any product video (MP4 only, checked with FFprobe;
`DESKVERSE_TICKET_MAX_VIDEO_MB` limits the size). The window then plays
it and checks it is vertical 9:16 and 5–90 s long
(`ownerVideoProblems`). The newest video uploaded after the script is the
one used; **Replace video** uploads another. The Top picks table shows
"Script ready · waiting for your video", then "Video uploaded" (or what
to fix). Uploading puts the ticket back to Draft, as any edit does;
nothing new starts. Pixel's subtitles, #ad and AI label come next.

## Finish, check, approve and post (steps 5–8)

All in Quill's **Latest script** window, under your uploaded video:

- **Pixel · Finish with Pixel** (`src/server/higgsfield/finish.ts`): FFmpeg
  burns one subtitle per scene (Quill's captions, stretched to the real
  length) and "#ad · Made with AI" at the top of every frame. Output:
  1080×1920 H.264, your sound kept. Stored in
  `<data>/higgsfield/<script>/<finish>/` with `finish.json` (inputs,
  filter, SHA-256). Uploading a new video starts over.
- **Vera** (`src/server/higgsfield/review.ts`): checks the file's SHA-256,
  1080×1920 H.264, same length, sound (a warning if there is none),
  labels and subtitles, black picture (blackdetect) and lineage (same
  script and upload). Any fail blocks approval.
- **Your approval + Relay** (`src/server/higgsfield/approve.ts`): edit the
  TikTok and Shopee Video post text (must have #ad and "Made with AI"; a
  link may only be your affiliate link; Shopee Video kept to 150
  characters, limit not verified), then **Approve**. Relay writes
  `packages/<tiktok|shopee_video>/` with video.mp4, post.txt and
  manifest.json, and shows the posting steps (TikTok's AI-generated
  content setting; Shopee's Add Products tag). Nothing is posted for you.

This lane is separate from the older slideshow flow (Pixel render jobs,
the Vera queue, Tempo and Relay publications in the database), which
stays as it was. Scheduling (Tempo) isn't wired to this lane yet.

## Step 3: Higgsfield shot list (`src/lib/quill/higgsfield.ts`)

Every new Quill script includes `higgsfield`: a 9:16 style line, an avoid
list for the negative prompt, one shot per scene (prompt, camera move,
length, voiceover, subtitle), a starting post caption with `#ad`, "Made
with AI" and hashtags, and step-by-step owner instructions.

The prompts ask Higgsfield to start from the product's own photo and to
show no on-screen text (Pixel adds it), no faces or real people's
likeness, no fake results, and no change in size, colour or shape. This
follows TikTok's rules for AI-generated content.

`validateScript` checks the shot list: one shot per scene, same subtitle
and voiceover as the script, no guarantees or invented experiences in the
prompts, and both `#ad` and the AI label in the post caption. Scripts
written before this change have no shot list and stay valid.

## Step 8: AI label in post text (`src/lib/relay/text.ts`)

`postTemplate(name, { aiGenerated: true })` adds "Made with AI.", and
`checkPostText(..., { aiGenerated: true })` refuses post text without a
clear AI label. The owner must also switch on the platform's own
"AI-generated content" setting when posting. Phase 2 sets `aiGenerated`
from the deliverable.

## Phase 2 (next)

- **Campaign pause:** a new workflow version (`campaign-v2`) with an
  `owner.video` stage between Quill and Pixel that returns `needs_input`
  until the owner uploads the MP4, plus a migration. `campaign-v1` stays
  for existing runs.
- **Owner video upload:** a ticket page control to upload the Higgsfield
  MP4 for a product, checked with FFprobe (H.264, 9:16, 15–60 s).
- **Pixel finishing:** a `pixel.finish` handler that burns in the script's
  subtitles, the #ad disclosure and the AI-generated label (FFmpeg
  overlay) instead of the slideshow render, keeping any audio.
- **Vera:** accept an audio track for imported videos (`expectAudio`),
  confirm the AI label in real frames, and flag clips whose length doesn't
  match the script.
- **Relay:** add Shopee Video as a channel and pass `aiGenerated` from the
  deliverable to the post text checks.
