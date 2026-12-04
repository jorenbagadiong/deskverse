# Deskverse brand guidelines

> **Provisional brand.** "Deskverse" is a working name and may change because of
> potential trademark conflicts. No domains or trademarks have been registered.
> Treat the name and logo as placeholders until legal clearance.

The live reference for everything below is the `/brand` page (`yarn dev`, then
open http://localhost:3000/brand).

## 1. Personality

Deskverse is a futuristic AI automation office staffed by playful chibi
office workers. Visual tone: **professional but playful**.

- The dashboard is calm, dense and trustworthy, like a serious SaaS tool.
- Personality comes from the pixel-art team, small motion details and warm
  accent highlights, never from clutter.
- Dark is the default theme ("night shift in a glowing office"); light is a
  full equal, not an afterthought.

## 2. Name & renaming

The brand name lives in one place: `src/config/brand.ts`.

```ts
export const brand = {
  name: "Deskverse",
  tagline: "Your AI automation office",
  description: "...",
  provisional: true,
  repositoryUrl: "...",
}
```

To rename:

1. Change `brand.name` (and the tagline/description if needed). The header,
   page titles, metadata, wordmark and copy all read from it.
2. Update the static favicon `src/app/icon.svg` if the mark changes (it cannot
   import TypeScript).
3. Set `provisional: false` once the name is cleared; the warning banner on
   `/brand` disappears automatically.
4. Update `package.json` `name` and this documentation.

## 3. Logo

**Concept:** a robot visor peeking through an office portal that sits on a desk:
the meeting point of "workspace" and "another world".

| Part   | Shape                       | Token                  |
| ------ | --------------------------- | ---------------------- |
| Frame  | Rounded square (rx 9 of 32) | `--primary`            |
| Portal | Arch doorway                | `--primary-foreground` |
| Desk   | Wide rounded bar            | `--primary-foreground` |
| Visor  | Rounded pill                | `--accent`             |

- Source: `src/components/brand/logo.tsx` (`LogoMark`, `Wordmark`, `Logo`).
- Animated version: `src/components/brand/animated-logo.tsx`.
- Favicon: `src/app/icon.svg` (dark palette, fixed hex values).
- Original artwork drawn for this project; it is not derived from any icon set.

**Usage rules**

- Minimum size: 16px for the mark. Below 24px, use the mark without the wordmark.
- Clear space: at least 25% of the mark's width on every side.
- The lockup is mark + wordmark set in Inter Semibold with tight tracking.
- Don't recolor parts outside the token mapping, add outlines, rotate, stretch
  or place the mark on busy imagery.
- The mark uses theme tokens, so it adapts automatically. Wrap a subtree in
  `.light` or `.dark` to force one palette locally.

## 4. Color

Components use **semantic tokens only** (e.g. `bg-primary`, `text-muted-foreground`,
`bg-surface-raised`), never raw hex values. Values are defined in
`src/app/globals.css` on `:root, .light` and `.dark`, and exposed to Tailwind v4
through `@theme inline`.

### Brand palette

| Token                | Dark      | Light     | Use                                |
| -------------------- | --------- | --------- | ---------------------------------- |
| `--background`       | `#080F1C` | `#F5F8FC` | App canvas                         |
| `--surface`          | `#111D2E` | `#FFFFFF` | Cards, panels                      |
| `--surface-raised`   | `#18273C` | `#FFFFFF` | Popovers, raised tiles             |
| `--surface-sunken`   | `#0B1424` | `#EAF0F7` | Wells, nested regions              |
| `--primary`          | `#2DD4BF` | `#087D76` | Main actions, focus, working state |
| `--secondary`        | `#A78BFA` | `#6A45D1` | Supporting actions, AI identity    |
| `--accent`           | `#FFB86B` | `#9A4A0A` | Highlights, approvals              |
| `--foreground`       | `#EAF3FF` | `#17202E` | Body text                          |
| `--muted-foreground` | `#9EB2C9` | `#4A5B70` | Secondary text                     |
| `--destructive`      | `#F87171` | `#C0262D` | Errors, destructive actions        |
| `--border`           | `#24364F` | `#D3DDE9` | Decorative dividers                |
| `--input`            | `#5A7394` | `#74859B` | Form control borders (≥ 3:1)       |
| `--ring`             | `#2DD4BF` | `#087D76` | Keyboard focus                     |

Each fill color has an `*-foreground` partner for text placed on it.

### Accessibility

`tests/design-tokens.test.ts` parses `globals.css` and enforces, in both themes:

- WCAG AA **4.5:1** for every text/background pair in use (body, muted, button
  labels, status text).
- **3:1** non-text contrast for the focus ring and input borders.
- That the `/brand` showcase metadata (`src/config/design-tokens.ts`) matches the CSS.

Other rules:

- Never communicate state with color alone. Status always shows icon + label.
- Every focusable element gets a 2px `--ring` outline with a 2px offset
  (global `:focus-visible` rule).

## 5. Typography

- **Inter** (variable), self-hosted from `@fontsource-variable/inter` through
  `next/font/local`. No network request at build or run time.
- Mono: system UI monospace stack, for IDs, timestamps and code.

| Utility         | Size / line-height | Weight | Use                 |
| --------------- | ------------------ | ------ | ------------------- |
| `text-display`  | 52px / 1.05        | 700    | Hero headlines      |
| `text-headline` | 32px / 1.15        | 650    | Page/section titles |
| `text-title`    | 20px / 1.3         | 600    | Card and sub-titles |
| `text-base`     | 16px / 1.5         | 400    | Body                |
| `text-sm`       | 14px               | 400    | UI labels, captions |
| `text-eyebrow`  | 12px, +0.12em      | 600    | Uppercase overlines |

Large sizes use negative tracking; body copy uses default tracking.

## 6. Spacing, radius & elevation

- Base unit: Tailwind's 4px spacing scale.
- Semantic spacing: `gutter` (16px), `gutter-lg` (32px), `stack` (24px),
  `section` (64px), `section-lg` (96px). Example: `px-gutter sm:px-gutter-lg py-section`.
- Content width: `max-w-content` (72rem).
- Radius: `--radius` 12px; cards use `rounded-xl`, pills use `rounded-full`.
- Elevation (theme-aware shadows):

| Utility          | Use                                      |
| ---------------- | ---------------------------------------- |
| `shadow-flat`    | Resting cards                            |
| `shadow-raised`  | Interactive tiles, notifications         |
| `shadow-overlay` | Hover lift, popovers, modals             |
| `shadow-glow`    | The single most important/active element |

Sunken surfaces (`bg-surface-sunken`) have no shadow.

## 7. Employee status language

| State                | Token                | Icon          | Motion (when allowed)                    |
| -------------------- | -------------------- | ------------- | ---------------------------------------- |
| Idle                 | `--status-idle`      | Moon          | None; calm and neutral                   |
| Working              | `--status-working`   | Loader circle | Pop-in, then a few halo pulses that stop |
| Waiting for approval | `--status-waiting`   | Hourglass     | Pop-in; warm accent draws attention      |
| Completed            | `--status-completed` | Circle check  | Pop-in + small upward "hop"              |
| Failed               | `--status-failed`    | Circle alert  | Pop-in + short horizontal shake          |

Labels and descriptions live in `src/config/employee-status.ts`.
`<StatusBadge>` renders the pill.

## 8. The team and Deskverse HQ (pixel art)

Implemented at `/office` (DV-002C replaced the DV-002 3D office): all seven
employees in a 2D isometric pixel-art office. How it is built:
[office-architecture.md](office-architecture.md).

### World: Deskverse HQ

- A **miniature diorama office**, seen from one fixed isometric angle (2:1,
  32×16 px floor tiles), floating on a base with visible thickness. No tall
  outer walls.
- **A private, glass-walled office for every employee**, in pipeline order
  around a shared middle: Scout, Quill, Pixel and Vera along the back; the
  Meeting Room, Pantry, Gaming & Rest Lounge and Reception (with the approval
  inbox) in the middle; Ledger, Relay and Tempo along the front. A hallway ring
  links every door: the handoff route.
- **Walls are low glass partitions** with a white frame cap and one door each,
  so nobody is ever hidden. Each door has a name plaque ("SCOUT · RESEARCH").
- **Floors tell rooms apart:** warm beige hallway tiles, each private office
  tinted from its owner's identity color with a matching rug, carpet in the
  meeting room, light tiles in the pantry, wood in the lounge.
- **Professional first, never neon-heavy.** Glow is reserved for screens,
  status lights and bubbles. Warm wood, plants and coffee balance the teal and
  violet.
- **Themes:** a warm day office and a navy night office, from the same pixels
  (palette swap).

### Characters: chibi office workers

- **Proportions (one shared rig):** about 28×36 px; the head is about 45–50 %
  of the height.
- **Drawing rules:**
  - a soft plum outline (`#2B2230`), never pure black;
  - light from the upper left, shading on the right;
  - small dot eyes with a white highlight, a small mouth and one blush pixel;
  - real hairstyles, shirts with collars, and an oval shadow under the feet.
- **Distinct silhouettes:** hairstyle, an accessory and a prop tell all seven
  apart even when faces are tiny. Tests enforce seven different outlines, not
  only colors.
- **Identity colors** are `--identity-*` tokens: the bright value colors the
  sprite outfits and screens; the darker, text-safe value is for light UI
  (WCAG AA, tested).
- **Directions:** four diagonals; SE and NE are drawn, SW and NW are mirrors.

| Employee | Role           | Color token               | Silhouette                                  | Outfit                          | Prop      | Personality                         |
| -------- | -------------- | ------------------------- | ------------------------------------------- | ------------------------------- | --------- | ----------------------------------- |
| Scout    | Research       | `--identity-scout` teal   | Messy brown hair under a teal cap, backpack | Teal shirt                      | Magnifier | Curious explorer (round eyes)       |
| Quill    | Scriptwriting  | `--identity-quill` purple | Long dark hair in a bun, glasses            | Purple top, white collar        | Notebook  | Focused storyteller (half-lid eyes) |
| Pixel    | Video          | `--identity-pixel` orange | Messy dark hair, big headphones             | Orange shirt                    | Camera    | Expressive creative (pill eyes)     |
| Vera     | Quality Review | `--identity-vera` blue    | Silver bun, glasses, lanyard badge          | Blue blazer over a white shirt  | Clipboard | Observant inspector (narrow eyes)   |
| Tempo    | Scheduling     | `--identity-tempo` violet | Short dark hair with a quiff, wristwatch    | Violet top, white collar        | Planner   | Calm organizer                      |
| Relay    | Publishing     | `--identity-relay` coral  | Ginger pigtails, messenger bag              | Coral top                       | Parcel    | Energetic messenger (round eyes)    |
| Ledger   | Analytics      | `--identity-ledger` gold  | Neat grey hair, glasses                     | Gold vest, white shirt, red tie | Tablet    | Analytical thinker (pill eyes)      |

### State visuals

| State     | Pose (animation)                             | Face               | Marker                        |
| --------- | -------------------------------------------- | ------------------ | ----------------------------- |
| Idle      | Sits at the desk breathing, or roams         | Personality face   | none                          |
| Working   | Sits and types at the desk                   | Focused            | "•••" bubble, lit monitor     |
| Waiting   | Faces the viewer, hand up (wave)             | Attentive "o"      | Hourglass bubble, amber light |
| Completed | Short celebration (jump, arms up), then sits | Happy ^ ^ and grin | Check bubble, green light     |
| Failed    | Slumped                                      | Sad eyes, frown    | "!" bubble, red monitor       |
| Resting   | Dozes on the lounge sofa                     | Eyes closed        | "Z" bubble                    |

Every state also appears as a `StatusBadge` (icon and label) in the UI, so
status is never color-only, and all animation respects
`prefers-reduced-motion` (poses hold still, moves are instant).

### Asset licensing

Every pixel is drawn by code in this repository: sprites are indexed pixel
maps in TypeScript, furniture is drawn with isometric primitives, and the
plaque font is a 3×5 pixel font in code. There are no image files, models,
texture packs or downloaded fonts in the office, so there is nothing
third-party to attribute and the art can live in the public repository.

## 9. Ideas parked for later: customer demonstration mode

**Idea only, not built.** A "demo mode" could let a prospective customer watch
the AI team run a scripted, offline scenario (e.g. research → script → review
→ publish) using static sample data, with guided captions, a reset button and
no real integrations or accounts. It would reuse the status language,
notification and progress patterns established here. The office's Demo mode
(DV-002C) is a first step in that direction.
