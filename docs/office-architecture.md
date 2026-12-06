# Office architecture (DV-002C)

The `/office` route is Deskverse HQ: a 2D isometric pixel-art office where the
seven AI employees work, take breaks and walk work over to each other. It's a
**simulator to watch, not a game**: there is no player character. You click
an employee to see what they're doing.

DV-002C Phase 1 replaced the DV-002 three.js office (two stories, then one
floor in DV-002B) with this one and kept every office function except camera
rotation (see §12). Phase 1 built **Demo mode** (simulated statuses, labelled
as such). Phase 2 added the read-only **Live mode** (§11): the default when
the local database is reachable, showing what the team is really doing.
Phase 3 made it a **full-screen office** (§14): it fills the window below the
site header with no page scroll, and the Team list, detail panel and Activity
feed became overlay panels inside it, like a game's interface.

Stack: Next.js App Router, React 19 and the **Canvas 2D API**. There is no
game engine, WebGL, image file, sprite sheet or downloaded asset: every pixel
is drawn by code in this repository.

## 1. Map and rooms

One floor of 28 × 20 floor tiles, drawn on a floating "diorama" base. World
units are tiles; +x runs to the screen's lower right and +z to its lower
left, so the back edges are x = 0 and z = 0.

```
  z 0  ┌ SCOUT ─┬ QUILL ─┬ PIXEL ─┬ VERA ──┐   private offices, back row
       │research│writing │ video  │quality │   (pipeline start)
  z 5  └───d────┴───d────┴───d────┴───d────┘
        ════════════ hallway z = 6 ═══════════╗
  z 7  ┌MEETING─┐┌PANTRY┐┌LOUNGE──┐  hallway  ┌RECEPTION┐
       │8 seats ││3 spts││3 games │  x = 22   d approval│
       │ screen ││island││sofa 2+1│           │ inbox   │
  z 13 └────────┘└──────┘└────────┘           └─────────┘
        ════════════ hallway z = 14 ══════════╝
  z 15 ┌───d────┬───d────┬───d────┐   coolers, printer, windows
       │ LEDGER │ RELAY  │ TEMPO  │   private offices, front row
  z 20 └────────┴────────┴────────┘
     x 0                          21            28
```

| Room                  | Contents                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| Private offices (7×5) | A desk, an office chair, a rug in the owner's color, a plant and themed props (below)                   |
| Meeting Room          | Conference table with a hologram, 8 chairs, a wall screen                                               |
| Pantry                | Island with a coffee machine and microwave, fridge, high table and stools; 3 spots                      |
| Gaming & Rest Lounge  | 3 gaming stations (desk, screen, chair), sofa (2 seats), lounge chair, coffee table, arcade, floor lamp |
| Reception             | Front desk with the **approval inbox** and a live count badge; 2 waiting spots                          |
| Hallways (Operations) | Water coolers, a printer, windows, plants; the handoff route between every door                         |

Themed props: Scout (bookshelf, globe, pinned research board), Quill
(bookshelf, reading chair, drafts, desk lamp), Pixel (dual monitors, green
screen, camera on a tripod, softbox), Vera (light table, checklist board),
Tempo (wall calendar, wall clock), Relay (satellite dish, parcel shelves,
broadcast console), Ledger (chart wall, filing cabinet, beanbag).

- **Walls** are low glass partitions (1.1 units: cut-away height) with a
  white frame cap, one door per room facing the hallway. Nobody is ever
  hidden behind a wall.
- **Floors:** warm beige hallway tiles; each private office tinted from its
  owner's identity color; carpet in the meeting room; light tiles in the
  pantry; wood in the lounge.
- **Name plaques** ("SCOUT · RESEARCH") hang on the back wall of each room
  (the north or west wall, the far side in this view), drawn in the canvas
  with a 3×5 pixel font, and are also listed in the DOM. Each sits at the
  point nearest its wall's middle where no nameplate of anyone at a desk,
  seat or spot can reach it (Tempo's lies on the floor just inside its back
  wall, the only clear place); a plaque a walker's nameplate passes over is
  hidden for that frame (so is one over a status bubble). Signs are drawn
  last, above furniture and sprites, and only from 2× zoom: at 1× the whole
  office is in view and they'd crowd it. Overlapping nameplates are nudged apart vertically,
  and the selected or hovered one is drawn on top (`src/lib/office-labels.ts`).

Rooms, bounds and doors live in `src/config/office.ts` (`ROOMS`,
`privateRoomBounds`, `roomAt`). The **furniture layout** lives in one list,
`src/lib/office-layout.ts`, which both the navigation (obstacles) and the art
read, so paths and drawings can never drift apart.

## 2. Code structure

```
src/app/office/page.tsx                 Server Component: hidden h1 + <OfficeExperience>
src/components/office/
  office-experience.tsx                 Client root: reducer, live store, full-screen layout
                                        (top bar, panels, bottom bar or tabs, sheets),
                                        fullscreen, Office / Floor plan, Live / Demo, card and
                                        drawer, free-roam / handoff / habit timers, live region
  office-panels.tsx                     Side panels, Team strip, Activity toggle, bottom tabs
                                        and sheets, and the panel-inset measurement hook
  about-office.tsx                      ⓘ "About this office" popover (the page intro)
  use-office-live.ts                    Live mode's poll (visible-only, no-store, fallback)
  mode-tag.tsx                          "Simulated" or "Live · updated hh:mm:ss"
  canvas/office-canvas.tsx              Lazy chunk: canvas host, pointer input, nameplates,
                                        tooltip, card positioning
  canvas/renderer.ts                    The Canvas 2D renderer (on-demand frames)
  status-card.tsx                       Status card (pinned beside the employee / bottom sheet)
  pixel-portrait.tsx                    Portrait SVG from the same sprite layers
  room-switcher.tsx, camera-controls.tsx, employee-list.tsx, employee-details.tsx,
  activity-feed.tsx, office-map.tsx (floor plan), scene-error-boundary.tsx
src/config/office.ts                    Employees, looks, plaques, tasks; rooms and doors
src/app/api/office/state/route.ts       GET /api/office/state (Live mode, read-only)
src/server/office/state.ts              The endpoint's bounded, read-only queries
src/lib/
  office-layout.ts                      Furniture placements (shared by navigation and art)
  office-navigation.ts                  Waypoint graph, walls, obstacles, routes – tested
  office-movement.ts                    Movement states, activities, labels, options – tested
  office-simulation.ts                  The reducer (both modes, live updates, handoffs) – tested
  office-live-state.ts                  Live mode: rows → office mapping, handoff and poll rules – tested
  office-roam.ts                        Free roam: weighted reasons, seeded random – tested
  office-motion.ts                      Walk stepping and animation choice – tested
  office-status-card.ts                 Card / tooltip / panel view-model – tested
  office-live.ts                        Live per-frame positions (mutable store)
  office-sprites/                       raster.ts (indexed grids), palette.ts, character.ts
  office-art/                           iso.ts, camera.ts, palette.ts, painter.ts, font.ts,
                                        scene.ts (floor, furniture, walls, plaques),
                                        dynamic.ts (monitors, bubbles, ring, badge)
  office-labels.ts                      Nameplate layout and plaque hiding – tested
  office-panels.ts                      Panel layout by width, session choices, follow target – tested
src/components/ui/popover.tsx           Popover (Radix, from the existing radix-ui package)
```

Data flows one way: `OfficeExperience` owns all state; the canvas and panels
render it. The canvas reports clicks and arrivals and writes per-frame
positions into the live store, never into React state.

## 3. Navigation and movement

`office-navigation.ts` is a hand-placed **waypoint graph** with Dijkstra
routes, kept from DV-002B and re-laid for this map:

- Each private office has a seat (the desk), an aisle point, a door point, a
  visitor spot and the hallway node outside its door.
- Hallway nodes run along the north (z = 6), east (x = 22) and south
  (z = 14) hallways, plus the open corners (coolers, windows, printer).
- Shared rooms: a path around the conference table with an approach point per
  chair, the pantry hub and spots, the lounge hub, a gaming aisle and sofa
  approaches, the reception hub and inbox spots.

Spots and capacities (unchanged): pantry 3 standing spots, lounge sofa 2 plus
chair 1, 3 gaming stations, meeting room 8 seats; plus 2 windows, 2 water
coolers, 2 inbox spots and one visitor spot per office. One person per spot,
reserved when they set off.

Walls (split at each door) and every solid furniture footprint are
obstacles. Unit tests check that every edge clears every obstacle by the
walker radius (seats may be stepped into by their own sitter), that no node
is inside furniture, that every route into a walled room crosses its wall
exactly once, inside the door, and that every desk and spot is reachable from
every other.

Movement is the DV-002B design: `at`, `walking` (with a route id, so stale
arrivals are ignored) or `stopped` mid-corridor, separate from task status.
Rules: working employees can't leave their desk (Busy with a task…), starting
work while away sends them back, and a full room reports "All spots are
taken". Interrupted walks resume from the live position.

## 4. Free roam

The DV-002B ambient-wandering toggle became **Free roam** (on by default;
**off by default under reduced motion**, in both modes, until the owner flips
the switch).
Every 4 seconds, one employee is considered:

1. Someone who has stayed at a roam stop for 3 ticks moves on: back to their
   office, or (half the time) on to another reason.
2. Otherwise the next idle or finished employee at their desk gets up with a
   **weighted reason**: coffee (3), the lounge (2), a game (2), a chat in a
   colleague's office (2), the water cooler (2), the window (1) or, for
   Ledger only, a nap on his beanbag (2). Reasons with no free spot are
   skipped.

**Idle habits** (Phase 3), from the same seeded source: each tick one roll
may make an idle colleague at their desk **stretch**; a colleague dropping by
another's office **waves**, and the host waves back from the desk if idle;
at the window they **look out** (a hand shading the eyes); Ledger **naps** on
the beanbag (`nap:ledger`, a seat like a chair). A habit lasts about 3 s and
ends at once if they get up or their status changes.

**Worker offline (Live):** Scout, Quill, Pixel and Vera stop roaming on their
own, but a break the owner sends them on with the movement buttons runs its
normal course; live updates don't send them back. Real status changes
(working, failed, blocked, needs you) still take priority.

Working employees never roam, so **at the desk means busy**; waiting employees
stay put with their hand up. In Live mode only **idle** colleagues roam (not
completed ones, who are busy handing work over), never someone with somewhere
to be (the inbox, their door, a handoff), and Scout, Quill, Pixel and Vera
stay in their offices while the worker is offline. Randomness comes from a seeded generator
(mulberry32) whose state lives in the reducer, so a seed always replays the
same day (tested).

## 5. Sprites

`src/lib/office-sprites/` composes **chibi office-worker sprites** at runtime
from indexed pixel layers; there are no image files.

- A frame is 28×36 px: shadow, back extras, legs, torso, arms, head, hair,
  prop, then **one soft outline** (`#2B2230`) traced around the whole
  silhouette, then face, collar and accessory details.
- Grids hold palette keys, not colors. Each employee has a palette (skin,
  hair, identity-colored outfit, accent), so recoloring never moves a pixel.
- Looks (`CharacterLook` in `config/office.ts`): hairstyle, outfit, glasses,
  one silhouette extra (backpack, headphones, lanyard, watch, messenger bag)
  and a prop (magnifier, notebook, camera, clipboard, planner, parcel,
  tablet). Tests require seven different outlines.
- Directions: SE and NE are drawn; SW and NW are mirrors.
- Animations: idle (4 frames), walk (8), sit and type (4), sit (2), wave (6),
  celebrate (6), slump (4), sleep (2), and from Phase 2 **carry** (8: the
  walk's legs with both hands on a manila folder; from behind only its edges
  show) and **drink coffee** (6: the mug at the chest, up to the mouth and
  down; in front views it's drawn over the face). Both are authored for SE
  and NE and mirrored for SW and NW, like the rest.
- Faces follow the DV-002 expression rules: a resting personality, happy for
  completed, sad for failed, an "o" mouth while waiting, focused while
  working, closed eyes asleep, and (Live) **worried** eyes when the owner is
  needed.
- The renderer composites each (employee, direction, animation, frame, face)
  once into a cached canvas.

| Status           | Pose                      | Bubble    | Monitor light  |
| ---------------- | ------------------------- | --------- | -------------- |
| Working          | Sits and types            | "•••"     | Identity color |
| Waiting          | Faces the viewer, waves   | Hourglass | Amber          |
| Completed        | Celebrates 3 s, then sits | Check     | Green          |
| Failed           | Slumps                    | "!"       | Red, pulsing   |
| Idle             | Sits, or roams            | none      | Off            |
| Resting (sofa)   | Sleeps                    | "Z"       | –              |
| Pantry           | Drinks coffee             | none      | –              |
| Needs you (Live) | Waves, worried face       | "!" amber | Amber          |
| Handoff (Live)   | Carries a folder out      | none      | –              |

Under reduced motion the celebration is skipped (the completed employee just
sits with a happy face and a check bubble) and nobody walks, so carry never
plays.

## 6. Renderer

`canvas/renderer.ts` is a small Canvas 2D engine inside the React tree.
React owns state and panels; the canvas only draws.

- **Projection:** 2:1 isometric, 32×16 px tiles at 1×, 16 px per unit of
  height (`office-art/iso.ts`).
- **Static layer:** the floor and every piece of furniture, wall and plaque
  are drawn **once** at 1× into an offscreen layer, rebuilt only when the
  theme changes. Zoom only rescales it. Plaques are cached the same way but
  drawn per frame in depth order, so one can hide under a passing nameplate.
- **Each frame:** the static layer, then characters, desk monitors, the
  selection ring and the inbox badge, **sorted by depth** (x + z). Furniture
  in front of a character is repainted only inside that character's silhouette
  (`source-atop` on a small scratch canvas), so people walk behind desks and
  sit behind them correctly, and translucent glass never doubles up. Status
  bubbles draw last.
- **On demand:** a frame is drawn only while something moves (a walk, a
  camera glide, a turn). Sprite loops (typing, waving, celebrating) schedule
  their next frame at the sprite's rate (about 8 per second) instead of 60.
  Idle with reduced motion draws nothing. Hidden tabs draw nothing, and the
  route unmounting stops the loop.
- **No React state per frame:** positions live in the live store
  (`office-live.ts`); overlays (nameplates, tooltip, status card) are moved by
  writing styles from the renderer's frame callback.
- **Sharp pixels:** nearest-neighbour scaling at whole-number zoom only, with
  `image-rendering: pixelated`. The device-pixel factor is a whole number
  capped at 2, so a 3× display does 2× work, not 3×.

## 7. Camera

`office-art/camera.ts` (pure, tested): a center point and a whole-number zoom
(1× to 6×).

- **Free area (Phase 3):** the overlay panels report the space they take on
  each side (`Insets`, measured from every visible `[data-occluder]`), and
  framing, centring, clamping and zoom all work in the free area between
  them (`freeArea`, `centreOn`). A selected employee lands at the free area's
  centre, so they're never under a panel; a world smaller than the free area
  is centred in it, not in the canvas. When panels open or close the camera
  reframes, unless the owner has zoomed or panned by hand.
- **Entire office** fits the floor at the largest whole zoom that fits the
  **whole canvas** (at least 1×; on narrow screens you pan): the office runs
  behind the panels at its edges, so 1920×1080 shows it at 2× with both panels
  open. Room views fit one room in the free area, and selection focus centres
  in the free area, so a selected employee is never under a panel.
- **Drag** to pan; **the wheel** (plain, or Ctrl/Cmd + wheel, which is also
  how trackpad pinches arrive) and **pinch** zoom one whole step at a time,
  keeping the point under the pointer still. The `/office` page never scrolls
  (Phase 3), so a plain wheel has nothing to trap; panels keep their own
  wheel. Zoom in, Zoom out and Reset view buttons do the same; Reset is exact.
- **Selection** centers the employee one zoom step closer and **follows them
  while they walk**.
- **Follow handoffs** (a switch in the Team panel, **off by default**): the
  camera keeps its zoom and glides after a colleague on a handoff walk, then
  returns to where it was. When it's off the camera never moves on its own.
- **No rotation:** flat sprites have one viewing angle (the rotate buttons
  and their tests were removed).
- The camera eases toward its goal; under reduced motion it snaps.

## 8. Status card, tooltip and panels

- **Hover:** a tooltip above the head with the name and one status line.
- **Click** someone (or press Enter on them in the team list): the **status
  card** is pinned beside them, follows them while they walk and flips sides
  near the edge. It shows a pixel portrait, name, role, a status pill (icon
  and label), a "needs you" box (Live mode), the "Right now" line, ticket and
  progress (Live mode), up to four recent events, and links to existing pages
  (tickets, approval inbox, schedule, Relay). Approving stays on the
  approvals page, so every safety check stays in one place.
- One card at a time. Escape, the close button or a click on empty floor
  closes it. Below 768 px it's a bottom sheet above the bottom tabs. When
  there's no room beside the character (a narrow free area), it moves above or
  below them rather than covering them. In the floor plan it sits in the right
  column.
- **More** on the card opens the **detail drawer** (Phase 3) on the right, in
  place of the Activity panel. While it's open the floating card is hidden
  (the selection ring stays); closing it brings the card and Activity back and
  returns focus to More. Escape closes the drawer first, then the card.
- From 768 to 1279 px the card is **compact**: narrower, keeping the status,
  "Right now", any "needs you" box, the ticket and More (Recent, progress,
  location and links are in the drawer).
- The card, tooltip and **detail panel** read one view-model
  (`office-status-card.ts`), so they never disagree. In Demo mode the card
  shows the simulated task copy from `config/office.ts`.
- The **team list**, detail panel (status, task, location, movement buttons,
  simulated actions, "Set state directly") and activity feed (max 4) are
  unchanged in Demo mode. In Live mode the simulated actions and "Set state
  directly" are hidden behind the note "Live: statuses come from your
  tickets.", and the "Simulated" tags become a "Live" tag with the time of the
  last update.
- **Room switcher:** Entire office, Operations (the hallway ring), Pantry,
  Lounge, Meeting Room, Reception and each private office (portrait buttons).
  Shared rooms show text from `lg` up; the strip scrolls sideways on phones.
- **Floor plan** (next to **Office**): the same office as HTML, one button per
  employee in their own office and who else is in each room. It fills the
  same area as the canvas, padded to the free area, with the same panels. The old WebGL
  check is gone: the canvas office works without WebGL or a GPU, and if the
  canvas ever fails, the floor plan is shown instead.
- **Fullscreen** is kept (Escape or the browser restore the layout; a refused
  request shows a notice).

## 9. Accessibility

- The canvas is decorative (`aria-hidden`); every action is in the DOM: the
  team list (one radio group, arrow keys), detail panel, card buttons, room
  switcher and floor plan. The viewport has a text description and a list of
  the door plaques.
- Status is never color-only: pose, face, bubble glyph and icon-and-label
  badges.
- One polite live region announces selection, status and location changes
  (Phase 3: it lives on the office itself, so it's always mounted).
- **Landmarks** (Phase 3): Office view (the whole office), Team, Activity and
  Details (complementary regions inside it). DOM order is the tab order: top
  bar → Team → the office (and the card) → bottom bar or tabs → Activity or
  the drawer. Panel toggles keep focus (collapse focuses the expand button,
  and back); closing the drawer focuses More.
- At 200 % browser zoom a 1280 px window is a 640 px layout: the side panels
  give way to bottom tabs instead of covering the office.
- **Blocked versus needs-you by shape** (Phase 3): "!" when the owner is
  needed, a padlock when an earlier step blocks the work, over the head and in
  the DOM badges ("Needs you" with an alert icon, "Blocked" with a padlock).
- Reduced motion: no loops, poses hold their most readable frame, moves are
  instant and the camera snaps.

## 10. Performance

Measured on 2026-12-04 against the production build in Chrome (Playwright,
headless), on the same Mac as the DV-002 measurements (Intel Core i5-6500,
AMD Radeon R9 M390), viewport 1440×900.

| Metric                            | 2D office (DV-002C)                        | 3D office (DV-002, §10 of the old doc)               |
| --------------------------------- | ------------------------------------------ | ---------------------------------------------------- |
| Frame rate while someone walks    | **60.4 fps** (median 16.7 ms, p95 16.7 ms) | 60.2 fps (DV-002) / 35.7 fps (DV-002B, busy machine) |
| Draw time per frame while walking | median 1.1 ms, p95 1.6 ms                  | n/a (GPU-bound)                                      |
| Walking, zoomed in to 3×          | 61.5 fps, draw median 1.1 ms               | –                                                    |
| Typing loops only                 | 8 frames/s (timed), draw 0.8 ms            | 60 fps while anyone worked                           |
| Idle with reduced motion          | **0 frames** in 5 s                        | 0 draw calls in 5 s                                  |
| JS heap after load                | **13 MB**                                  | 40–54 MB                                             |
| Office chunk (gzip)               | **13.5 KB** (35.5 KB raw)                  | ≈254 KB (three.js + R3F)                             |

The sprite compositor (about 16 KB gzip) also ships with the pixel portraits
used in the team list, floor plan and brand page.

### Phase 2 (Live mode)

Measured on 2026-12-05 in WSL2 (Ubuntu 24.04, PostgreSQL 16.15), production
build, Playwright's headless Chromium (no GPU), 1280×900.

| Metric                                    | Live mode                                                                              |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/office/state`, route in-process | p50 **5.9 ms**, p95 **7.7 ms** (200 calls, seeded database, `yarn test:db`)            |
| Same, over HTTP from the browser context  | p50 **12.7 ms**, p95 **14.7 ms** (100 calls, E2E scratch database with all suite data) |
| Poll payload                              | **2.0–2.8 KB** of JSON every ≈5 s while visible (none while hidden)                    |
| Statements per poll                       | ≈10, one READ ONLY transaction                                                         |
| Frame rate during a handoff walk          | **59.9 fps** median (16.7 ms), p95 33 ms                                               |
| Idle with reduced motion, across polls    | **0 frames** (an unchanged poll doesn't touch the canvas)                              |

### Phase 3 (full-screen office)

Measured on 2026-12-05 in WSL2, production builds of `main` (Phase 2) and
this branch side by side, Playwright's headless Chromium (no GPU),
1440×900 unless noted.

| Metric                               | Phase 2                 | Phase 3                          |
| ------------------------------------ | ----------------------- | -------------------------------- |
| Idle with reduced motion             | 0 frames in 5 s         | **0 frames** in 5 s              |
| Idle with motion (typing loops only) | 38 frames in 5 s        | 39 frames in 5 s                 |
| Walking (1280×900, a 1.5 s walk)     | 59.9 fps (E2E)          | **59.9 fps**, draw median 0.8 ms |
| JS heap after load (after GC)        | 10.1 MB                 | 10.7 MB                          |
| Office canvas chunk                  | 38.2 KB raw, 14.4 KB gz | 39.4 KB raw, 14.6 KB gz          |

Two findings fixed on the way: large panels with a backdrop blur halved the
walking frame rate (now no blur on them), and a camera goal outside the
clamp range kept the frame loop running at 60 fps while idle (goals are now
clamped before easing; tested).

## 11. Modes

The office has two modes, switched with the **Live / Demo** toggle above the
canvas (the switch is announced in the detail panel's polite live region).

- **Demo** (Phase 1): simulated statuses, the simulated actions and "Set state
  directly", "Simulated" tags. Exactly as Phase 1 built it.
  `/office?mode=demo` opens straight in Demo without contacting the database.
- **Live** (Phase 2, the default): what the team is really doing, read from
  the local PostgreSQL database. Still a simulator to watch: **the office
  never writes anything**, and approving stays on the Approval Inbox.

If the database isn't reachable the office opens in Demo with one line saying
why ("Database not running: showing demo", "Database not configured: showing
demo").

### Data flow

```
PostgreSQL ──(one READ ONLY transaction)──► src/server/office/state.ts   rows
            ──► src/lib/office-live-state.ts buildOfficeLiveState()        pure mapping
            ──► GET /api/office/state (local-only, no-store JSON)
            ──► use-office-live.ts (poll ≈ 5 s, visible tab only)
            ──► officeReducer({ type: "liveUpdate" })                      same state as Demo
            ──► card · tooltip · detail panel · team list · floor plan · activity feed · canvas
```

There is no parallel state: the live response is stored in the reducer
(`state.live`), statuses go into the same `statuses` record Demo uses, and the
status-card view-model (`office-status-card.ts`) reads the live entry for the
"Right now" line, ticket, progress, "needs you", recent events and links. So
the card, tooltip, panel, team list, floor plan and feed always agree.

### The endpoint: `GET /api/office/state`

- Guarded and mapped like every Deskverse route (`handle()` in
  `src/server/tickets/http.ts`: the local-only checks of
  `src/server/http/local-api.ts`, then the shared error mapping). A stopped or
  unconfigured database returns the existing 503 shape
  (`database-unavailable` / `database-unconfigured`), which the client treats
  as "use Demo".
- **Read-only by construction:** every statement runs in one
  `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction (a consistent
  snapshot in which PostgreSQL refuses any write) and is a `SELECT` / `WITH`.
  No INSERT, UPDATE, DELETE or DDL, and no migration.
- **Partial schemas degrade per employee:** `to_regclass()` checks every table
  first, so a database at migration 0009 (no Relay tables), an empty one or
  one with no Deskverse tables at all never throws.
- **Bounded:** about ten statements whatever the data: the clock, the table
  check, the worker heartbeat (`campaignWorkerAvailable()`), one `DISTINCT ON`
  pass for the most relevant task of each pipeline stage (with indexed
  per-run counts), the newest completion per stage, recent events (at most
  four per source per ticket, `LIMIT`ed laterals), the approval inbox's pending
  count, and one aggregate each for Tempo and Relay. Never one query per
  employee.

Response:

```ts
{
  generatedAt: string // the database's now()
  worker: {
    online: boolean
  }
  inbox: {
    pending: number
  } // the Approval Inbox's "pending" rule
  employees: Record<
    EmployeeId,
    {
      status
      rightNow
      ticket
      progress
      needsYou
      recent
      links // StatusCardModel fields
      destination: "desk" | "inbox" | "door"
      eventKey: string // "<ISO time>|<id>" of the newest handoff-worthy event
    }
  >
}
```

### Mapping (`src/lib/office-live-state.ts`, unit-tested)

| Employee                  | Source                                                                                                                                                                             | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scout, Quill, Pixel, Vera | The most relevant `worker_tasks` row of their stage (`scout.research`, `quill.script`, `pixel.render`, `vera.review`): running first, then needs_input or blocked, then the newest | `running` → working ("Researching AFT-0007 · …"). `queued`, `waiting_dependencies`, `retry_wait` → idle, "Next up: …". `needs_input` → waiting, needs you (the task's message or a plain fallback), to the inbox. `blocked` → waiting, needs you (the reason), stays at the desk, unless a needs_input task in the same run and product blocks it (an owner action): then to the inbox. `failed` → failed, unless a newer task for the same stage and ticket superseded it. `completed` → completed for 3 minutes, then idle. `cancelled` → idle. Progress = that stage's tasks done in the same run, when there's more than one. Recent: `run_events`, `task_attempts` and `ticket_events` for that ticket, newest four |
| Vera, also                | The Approval Inbox's pending rule (shared SQL with `listApprovals`)                                                                                                                | Videos pending and Vera not busy: "N videos waiting for your approval", linking to `/approvals`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Tempo                     | `tempo_schedules`, `tempo_settings`                                                                                                                                                | Active schedules and the next time, in the owner's time zone as `/schedule` shows it. Working for 3 minutes after a schedule is created or changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Relay                     | `relay_publications`, only if `to_regclass` finds it                                                                                                                               | Counts by state. Any needing attention → waiting, needs you, to the inbox. Without the table: idle, "Publishing isn't set up on this database yet"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Ledger                    | none                                                                                                                                                                               | Idle, "Off duty: analytics arrive in DV-008A", no links                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

- **Worker offline** uses the app's own rule, `campaignWorkerAvailable()`
  (a campaign-capable worker seen within 15 s), so the office and the campaign
  launch button never disagree. Then Scout, Quill, Pixel and Vera are idle
  ("Worker offline: …") and don't roam on their own, though a break the owner
  sends them on still happens; a "Worker offline" pill under the top bar
  expands to the `yarn worker:start` hint.
- **Inbox capacity:** two spots (`INBOX_SPOTS`). In pipeline order the first
  two who need the owner get them; anyone else waits at their own office door.

### Behaviour in the office

- **Working:** sits and types ("•••").
- **Completed:** celebrates (3 s), then a **handoff walk**: carries a folder
  to the next office in pipeline order (Scout → Quill → Pixel → Vera →
  reception desk → Tempo → Relay → Ledger), stands at the door for 1.5 s and
  walks back. Handoffs are detected by an **event key** growing between two
  polls (the newest completion per stage; for Vera also the newest pending
  video, for Tempo the newest schedule, for Relay the newest publication),
  never by time. The first response after a load is only a baseline, so a
  reload never replays old handoffs. Working colleagues never leave their desk
  for a handoff; it's still recorded in the activity feed.
- **Needs you:** walks to the inbox (or waits at the door), worried face, "!"
  bubble; walks back once it's resolved. **Blocked:** "!" at the desk.
- **Failed:** slumps at the desk, red monitor, "!" bubble.
- **Idle:** free roam as in Demo; coffee at the pantry is the drink animation.
- **Movement buttons** still work for idle employees (cosmetic); everyone
  else's breaks are disabled with a reason.
- **Reduced motion:** no walks (positions snap), no carry or celebration;
  status still reads through pose, face, bubble and badge.
- **Announcements:** real status changes add an activity-feed entry and one
  polite announcement; the first snapshot and unchanged polls announce
  nothing.

### The client poll

`use-office-live.ts` polls about every 5 s with `cache: "no-store"`, only
while Live is on and the tab is visible (hiding the tab aborts the request in
flight; showing it polls at once). A 503 from the endpoint means "use Demo" at
once; any other failure falls back after three in a row ("Lost contact with
the live office: showing demo"). It never writes to the console (a browser
may still log the 503 response itself, once).

## 12. What changed from the 3D office

| Function                                                                 | In 2D                                                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------- |
| Click to select; camera focus and follow; ring and highlighted nameplate | Kept, plus hover tooltip and status card                 |
| Team list, detail panel                                                  | Kept (the panel reads the card's view-model)             |
| Movement buttons and disabled reasons                                    | Kept; "workstation" is the desk in the private office    |
| Simulated actions, "Set state directly"                                  | Kept (Demo mode)                                         |
| Ambient wandering                                                        | Kept as **Free roam**, now on by default                 |
| Room switcher                                                            | Kept, plus Reception and the seven private offices       |
| Zoom, reset, drag                                                        | Kept, in whole zoom steps                                |
| **Rotation**                                                             | **Removed**: sprites have one viewing angle              |
| Fullscreen                                                               | Kept                                                     |
| 2D map / no-WebGL fallback                                               | Kept as the **Floor plan** view; the WebGL check is gone |
| Activity feed, live region, reduced motion                               | Kept                                                     |
| Lazy client-only chunk                                                   | Kept (a Canvas chunk, not three.js)                      |

Removed: `src/components/office/scene/**`, `use-webgl-support`, the 3D-only
tests (`three-console`, 3D camera and character tests), and the `three`,
`@react-three/fiber`, `@react-three/drei` and `@types/three` packages.

## 13. Testing

- **Phase 3:** camera insets (selection never under a panel; Entire office 1×
  with panels open, 2× collapsed at 1920), panel defaults by width and stored
  choices, Follow handoffs off means no follow target, padlock versus "!",
  folder drops when the sender is busy (and none under reduced motion),
  deterministic habits for a seed, and golden fingerprints for the new frames
  (`tests/office-panels.test.ts`, `tests/office-polish.test.ts`). E2E
  (`e2e/office-fullscreen.spec.ts`, plus updated office, living-office,
  mobile, fallback and Live specs): no vertical scroll at 1920×1080, 1440×900,
  1280×800, 1024×768, 768×1024, 390×844 and 375×667; panels by click and
  keyboard, remembered for the session; the More drawer and Escape order; a
  selection staying in the free area; the wheel zooming; bottom tabs and
  sheets on phones; ⓘ; fullscreen; the floor plan; 200 % zoom; other pages
  still scrolling; Follow handoffs on a real handoff (database suite).

- **Unit:** sprite compositor (deterministic pixels, palette swaps,
  mirroring, seven silhouettes), projection and depth sorting, camera framing
  and whole-number zoom, office art, navigation (clearance, doors,
  reachability, capacities), reducer and movement, free roam (seeded), walk
  stepping and animation choice, and the status-card view-model.
- **Unit (Phase 2):** the live mapping with fixtures for every task status,
  Relay table absent and present, an empty database, worker online and
  offline, inbox counts and overflow to the door, handoff detection by event
  key (no replay on reload), the poll's fallback rules, the reduced-motion
  free-roam default, the reducer's live actions (`tests/office-live-state.test.ts`,
  `tests/office-live-reducer.test.ts`), and the carry and drink frames
  (golden fingerprints, mirroring, folder and mug pixels).
- **Database (`yarn test:db`, `tests/db/office.db.test.ts`):** the route
  against seeded runs (running, needs_input, blocked, failed, completed) and a
  real video pending approval, a database at migration 0009, an empty
  database, a stopped server, and proof that the endpoint never writes (only
  SELECT statements; it works on sessions with
  `default_transaction_read_only=on`; row counts unchanged).
- **E2E with the database (`E2E_DATABASE=1`, `e2e/tickets-office.spec.ts`):**
  Live by default, statuses, card and tooltip matching seeded rows, a status
  change between polls (activity entry and handoff walk), needs-you at the
  inbox, the worker-offline banner, a database outage falling back to Demo,
  the Demo toggle, 375 and 768 px, timing, no console errors, no request
  leaving 127.0.0.1.
- **E2E without the database (`e2e/office-live.spec.ts`):** Demo with the
  explanation, three failed polls → Demo, `?mode=demo`, the reduced-motion
  free-roam default, and 0 frames across polls while idle in Live mode. The
  Phase 1 office specs open `/office?mode=demo` (assertions unchanged).
- **E2E** (desktop, 375, 360 and 768 px, and a no-WebGL, no-GPU profile):
  selection by click and keyboard, tooltip and card (open, follow, close),
  every movement button and its disabled reasons, free roam, every room view,
  zoom and reset, fullscreen, the floor plan, reduced motion (no frames while
  idle), themes, no console errors, and no request leaving 127.0.0.1.

## 14. Full-screen layout (Phase 3)

```
┌───────────────────────── site header (unchanged) ─────────────────────────┐
├───────────────────────────────────────────────────────────────────────────┤
│ [● Live · 19:39] [Live|Demo] [Office|Floor plan]       [ⓘ] [⛶ fullscreen] │
│ ┌──────────┐                                                ┌───────────┐ │
│ │ TEAM   ⟨ │                                                │ ACTIVITY ⟩│ │
│ │ …        │            (canvas fills the whole area)       │ …         │ │
│ │ Free roam│                                                └───────────┘ │
│ └──────────┘                                                              │
│ [+][−][↺]        [ Office · Scout · Quill · … · Reception ]               │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Height:** `calc(100dvh - var(--site-header-height))`. The variable
  defaults to the header's CSS height (`h-14` plus its border) and the page
  sets it from the header's measured height, so the office never scrolls
  (at any zoom). Fullscreen (on the whole office, panels included) uses
  `100dvh` and hides the site header as before.
- **Page intro:** the eyebrow and paragraph moved into the ⓘ "About this
  office" popover; the `h1` stays, visually hidden.
- **One grid over the canvas:** areas `top`, `team`, `side`, `bottom`; the
  canvas (or floor plan) and the card sit behind them. Panels take pointer
  events, so clicks and wheels on them never reach the canvas.
- **Panels:** the card surface at 95 % opacity, the cards' ring and radius;
  they slide in only when motion is allowed. Large panels have **no backdrop
  blur**: re-blurring them over a moving canvas every frame halved the walking
  frame rate without a GPU (30 fps instead of 60, measured); small chips keep
  their blur as before.

| Width       | Default                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ≥ 1280 px   | Team and Activity expanded                                                                                                                                                                                                                              |
| 768–1279 px | Team as a strip of portraits with status icons; Activity as an icon with the unread count                                                                                                                                                               |
| < 768 px    | No side panels: bottom tabs (Team · Activity · Rooms) open bottom sheets; the card and drawer are sheets too. One row of top controls: the Live tag, the worker pill, the zoom buttons and a "⋯" menu (Live/Demo, Office/Floor plan, About, fullscreen) |

The owner's collapse and expand choices are remembered for the session
(`sessionStorage`, read and written defensively). The worker-offline notice
is a pill under the top bar that expands, at every width.

### Polish

- **Handoffs read at 1×:** the carried folder is 14×7 with its own dark edge
  (the silhouette outline makes it two pixels), a highlight row and brighter
  colors.
- **Handoff while busy:** when the sender can't walk (working, failed, or
  needed elsewhere) a small folder drops onto the receiver's desk (or the
  reception desk) with a short pop, besides the activity entry. Walks are
  never queued; under reduced motion there's no drop.
- **New frames**, indexed pixel maps authored for SE and NE and mirrored:
  stretch (4), look out of the window (4), nap (2), a seated wave (4).
