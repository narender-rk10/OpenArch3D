# Hard-coded values: full audit

> **Update, F-222:** problems 1, 4, 5 and 6 are fixed, and so are 2, 3 and 7 where they turn on a country: the AI now answers for each country (rules, floor height, prices, currency), checked and kept, with the cited sets as the fallback. The outside addresses and the picture model are configurable, and the phone buttons stack themselves. Still fixed on purpose: safety limits, toolbar and screen lists, drawing colours, test values. Still open: the landing page's own colours.

2026-12-14. Covers `apps/studio` (server and web), `packages/*/src` and the start scripts. Tests and QA scripts are listed separately at the end.

Each line says whether the value should stay as it is (**Fine**), should move into settings or data (**Move**), or is a bug (**Fix**).

## 1. Problems found

| # | What is fixed | Where | Effect | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Area utility costs are always in rupees, written in lakh and crore. | `packages/services/src/city/calc.ts:1112` (`rupees()`); used in `utilities.tsx:230, 370, 392`, `city/svg.ts:116`, `mcp-router/src/utilities.ts:100` | A township in the US or UK shows "₹12.4 cr", with no note that the rates are Indian. | **Fix:** show the project's currency and the same "no price list for your country yet" note that the Cost report gives. |
| 2 | Area utility design rules are Indian only (CPHEEO water and sewer manuals, URDPFI planning). | `packages/services/src/city/rates.ts` | Every country's township is sized to Indian rules, and the screen does not say so. | **Fix:** say "Sized to Indian rules (CPHEEO, URDPFI)" on the screen; adding other countries' rules is a larger job. |
| 3 | There is only one price list, India's (INR). | `packages/engineering/src/boq.ts:88` (`DEFAULT_TABLE`) | The Cost report already warns about this ("There is no price list for X yet") . Honest, but limited. | **Move:** price lists as data files, one per country, when there are real ones. |
| 4 | Two different lists say which country uses which rule set. | `packages/services/src/standards.ts:22–23` and `packages/engineering/src/codes.ts:70–71` | Canada uses the US rules on the Services page but the international rules on the Codes page. The India list is written twice. | **Fix:** one shared country table, with a column for the wiring rules and one for the building rules. |
| 5 | Different defaults when a project has no country: Services and the spec assume India; projects, Codes and Fire assume International. | `packages/spec/src/schema.ts:311, 495`; `standards.ts:370`; `codeRegionOf('')`; `assets/src/regions.ts:44` | A project with no country is checked against Indian wiring rules but international building rules. | **Fix:** one default. |
| 6 | Building use offers only 4 choices: residential, office, mixed use, hotel. | `apps/studio/web/src/start.tsx:288` | Schools, hospitals, shops, warehouses and similar can't be picked in the form; they can only be typed in the brief. | **Fix:** take the list from the uses the engines know. |
| 7 | Storey height is 3.2 m in two places. | `packages/compiler-2d/src/district.ts:19`, `packages/solver/src/osm.ts:17` | Imported and massed buildings always have 3.2 m floors. | **Move:** one shared constant. |

## 2. Outside services (fixed addresses)

| Address | Where | Verdict |
| --- | --- | --- |
| Google Gemini API, `generativelanguage.googleapis.com` | `mcp-router/src/llm.ts` | Fine: the base address can be changed in `.env`. |
| Furniture files on a public Supabase bucket | `mcp-router/src/objects.ts` | **Move** to `.env`. It is someone else's bucket: if they take it down, furniture downloads stop. |
| OpenStreetMap Overpass, four mirror servers | `mcp-router/src/tools.ts` | Fine: several mirrors are tried in turn. They could also go in `.env`. |
| Ground heights, `api.opentopodata.org` | `mcp-router/src/utilities.ts` | **Move** to `.env`. |
| Studio port 3200, MCP port 3100, host 127.0.0.1, data folder `.data` | `scripts/studio.ts`, `mcp-router/src/server.ts` | Fine: these are defaults, and `.env` overrides each one. |

## 3. AI settings

| What | Where | Verdict |
| --- | --- | --- |
| Image model `gemini-3.1-flash-lite-image` | `mcp-router/src/llm.ts:175` | **Move:** this model is fixed whenever the Google address is used, so a newer image model needs a code change. |
| Timeouts: 30 s, 120 s; rate-limit waits of 15 s, up to 120 s; 4,000 tokens per reply | `mcp-router/src/llm.ts` | Fine: each can be set through config. |
| At most 12 agent steps, tool results cut at 20,000 characters, a 45-minute tool timeout | `mcp-router/src/agent.ts:14, 15, 119` | Fine: these are safety limits. |
| Build budget at most 400 calls, 65,536 tokens per part | `mcp-router/src/orchestrate.ts:85, 99` | Fine: `OPENARCH3D_BUILD_BUDGET` and `OPENARCH3D_BUILD_DAILY_CALLS` set the budget. |
| An API key in the code | none found | **Fine.** Keys are read only from `.env`. The "AIza…" matches in `.data/artifacts` are inside image data, not keys. |

## 4. Server limits (deliberate safety values)

| What | Where |
| --- | --- |
| Login window 15 min, sign-up window 1 h | `server/index.ts:66, 112` |
| Request body 5 MB, credentials 16 KB, imports 5 MB, logo 2 MB, picture 8 MB, 3D object 40 MB | `server/index.ts:114, 115, 269, 278, 279, 393` |
| Brief up to 20,000 characters, up to 3–4 pictures of 3 MB each | `server/index.ts:274, 1022, 1025` |
| Share cache 10 min, model list cached 10 min, 500 shared pages cached | `server/index.ts:277, 458, 476` |

Verdict: **Fine.** These protect the server. They could move to `.env` if someone hosts the studio for many users.

## 5. Engineering reference data (cited and changeable)

| What | Where | Verdict |
| --- | --- | --- |
| Wiring and plumbing rules for India, the US and Europe, each value with its standard and edition | `services/src/standards.ts:117` | Fine as data. Only 3 sets exist; other countries use the nearest one, and the screen says so. |
| Building rules: room sizes, doors, ceilings, stairs and access, for India, the US and International | `engineering/src/codes.ts:39` | Fine: every value can be replaced in Settings. |
| Fire limits, lighting levels, solar yields, structure grades (M20–M40, Fe415–Fe550) | `engineering/src/*.ts` | Fine: shown in Settings. The structure grades are Indian names. |
| City design numbers: people, water and power per zone | `services/src/city/rates.ts` | See problem 2. |

## 6. Screens: fixed lists and labels

| What | Where | Verdict |
| --- | --- | --- |
| Toolbar tabs and tools | `web/src/ribbon.tsx:48` | Fine: this is the app's layout. |
| 7 extra systems on the Services page | `web/src/services.tsx:20` | Fine: they match the engine's 7. |
| Electrical and plumbing drawing tools | `web/src/services.tsx:39–40` | Fine. |
| Project scopes, outputs and 8 style boards | `web/src/start.tsx:27, 29, 50` | Fine. Style boards could move to data if more are added. |
| Area zones and scales | `web/src/area-editor.tsx:68, 80` | Fine: they match the spec. |
| Marketing formats, videos and ads | `web/src/marketing.tsx:42–54` | Fine. |
| Export list | `web/src/project.tsx:770` | Fine. |
| Homepage text (steps, outputs, audiences) | `web/src/landing.tsx:28–45` | Fine: this is page copy. |
| Legend names in the walkthrough | `services/src/three.ts:22, 44` | Fine. |
| Example briefs, such as "A 12-storey residential tower" | `web/src/start.tsx:44` | Fine: these are examples. |
| Backup country list (3) if the server sends none | `web/src/services.tsx:151` | Fine: a fallback only. |

## 7. Colours

| What | Where | Verdict |
| --- | --- | --- |
| 52 different hex colours in components | `area-editor.tsx`, `marketing.tsx`, `services.tsx`, `start.tsx`, `utilities.tsx` | Mostly drawing colours (pipes, zones, style-board swatches), which is allowed. Any that colour the interface itself should use tokens. |
| Hex colours in stylesheets | `styles.css` (86, the theme tokens), `landing.css` (55), `services.css` (12), `engineering.css` (1), `studio-f197.css` (1) | `styles.css` is where the tokens belong. `landing.css` has 55 of its own colours: **Move** to tokens. |

## 8. Fixed screen positions

| What | Where | Verdict |
| --- | --- | --- |
| Walkthrough buttons on phones at set heights (50, 110, 170 … 470 px); panels at 110 px from the top; legend at 150 px from the bottom | `packages/tour/src/index.ts:297, 313, 346` | **Move:** stack the buttons automatically, so adding one needs no renumbering. |

## 9. Tests and QA only

| What | Where |
| --- | --- |
| Test keys such as `test-key`, `sk-secret` | `packages/mcp-router/test/*.ts` |
| `studio.example.com`, `scrape-me` | `apps/studio/test/app.test.ts` |

Verdict: **Fine.** These are fake values for tests.

## Suggested order

1. Problem 1: area costs in the project's currency, with a note.
2. Problems 4 and 5: one shared country table and one default.
3. Problem 6: every building use in the form.
4. Problem 2: say on the screen that areas are sized to Indian rules.
5. Move the Supabase, opentopodata and image-model settings to `.env`.
6. Problem 7, the landing colours, and phone button stacking.
