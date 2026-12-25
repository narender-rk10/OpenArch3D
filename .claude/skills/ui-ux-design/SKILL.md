---
name: ui-ux-design
description: How to design and check UI in OpenArch3D Studio. Use before building or changing any screen, page, panel, form, or style in apps/studio/web, including the public homepage, and when reviewing UI or UX.
---

# UI and UX in OpenArch3D Studio

People here describe a building in plain words and get plans, 3D, walkthroughs, services and marketing.
Many are not architects. Every screen should say what it is for and what to do next.

## Before writing code

1. Name the page's one job and who is on it (homeowner, architect, builder or developer, buyer).
2. Read the screen as it is now: its component, its CSS, and a screenshot.
3. Sketch the layout in words: what is first, what is second, what can go. Pick one memorable element
   at most, taken from the product itself (a plan, a model, a map, a scale from room to city).
4. Check every claim in the copy against `CHANGELOG.md` and the code. Never promise what is not built,
   and keep the limits stated (drafts, indicative engineering, artist's impressions).

## The look (F-197)

Warm paper, a serif for headings, plain sans for text, black pill buttons, soft cards, gentle motion.

| Token | Use |
| --- | --- |
| `--bg`, `--surface`, `--sunken` | page, card, recessed area |
| `--ink`, `--muted` | text, secondary text |
| `--line` | borders and dividers |
| `--accent`, `--accent-ink`, `--accent-soft` | primary action (ink on paper, inverted in dark) |
| `--good`, `--warn`, `--bad` (and `-soft`) | state only, never decoration |
| `--serif` | `h1`, `h2`, section titles, at weight 600 |
| `--shadow` | raised surfaces |

- Tokens live in `styles.css`; the look in `studio-f197.css`. Do not hard-code a UI colour. Drawings may
  have their own variables, each with a light and a dark value.
- Both themes must work: `prefers-color-scheme` and `data-theme="light|dark"` on the root.
- Reuse `.button` (`.primary`, `.quiet`), `.card`, `.notice`, `.field`, `.muted`, `.small` before adding a class.
- Radius: pills for buttons and chips, 14–22 px for cards and panels. Spacing in steps of 4 px.
- Icons are inline 24 px SVG line icons, stroke 1.7. No emoji as icons, no icon library.
- Pictures are drawn (SVG) or the user's own. No stock photos, no remote assets: the page's security
  policy blocks them.

## How it should behave

- One primary button per view. A control says what it does ("Build it", "Withdraw link"), and keeps that
  name through the whole flow.
- Every state is designed: loading, empty, error, busy, done. An error says what happened and what to do.
  An empty screen invites the first action.
- Anything destructive or outward-facing asks first (`useConfirm`), never `window.confirm`.
- A feature is reachable from the screen, the chat and the toolbox. Weather is set by chat only; time of day
  also has a slider in the 3D model and the walkthrough (F-253).
- Plain words from the user's side, sentence case, no filler. Say "room", "wall", "link", not the system's
  internal names.
- Motion explains a change. Anything that moves for more than five seconds has a pause button, and
  `prefers-reduced-motion` starts it still. Animate with CSS or the `three` already installed (loaded
  with `import()`, drawn only while on screen); add no animation library without a reason.

## Quality floor

- Works at 390 px wide with no sideways scroll, and at 1360 px.
- Keyboard reaches everything in a sensible order; focus is visible.
- Real elements: `button` for actions, `a` for places, labels on inputs, `aria-pressed` or `aria-current`
  for chosen state, `alt` or `aria-label` on meaningful pictures, `aria-hidden` on decoration.
- Text contrast at least 4.5:1 in both themes; touch targets at least 40 px high.
- Headings in order: one `h1`, then `h2`, then `h3`.

## Check it

1. `tsc --noEmit -p apps/studio/web/tsconfig.json` and `eslint apps/studio`.
2. `vite build` in `apps/studio` (the studio serves the built files).
3. Look at it: screenshots in light and dark, wide and phone. In automated Chrome use SwiftShader, never
   the GPU.
4. `scripts/e2e-studio.ts` looks for visible text. Update it when wording it relies on changes.
5. Remove one thing that is not earning its place.
