<div align="center">

<img src="docs/logo.svg" width="128" height="128" alt="OpenArch3D logo" />

# OpenArch3D - AI-Native Building Design Studio

**Self-hosted · From One Room to a Township · Words → Plan → 3D → Walkthrough**

Describe a home, an office or a township in your own words. Get a checked plan and a 3D model you can edit, paint, furnish and walk through, with its wiring, plumbing, drawings and films. Powered by React, three.js, Hono and LiteLLM.

[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Node.js](https://img.shields.io/badge/Node.js-22+-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=threedotjs&logoColor=white)](https://threejs.org)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vite.dev)
[![Hono](https://img.shields.io/badge/Hono-4-E36002?logo=hono&logoColor=white)](https://hono.dev)
[![LiteLLM](https://img.shields.io/badge/LiteLLM-any_provider-7C3AED)](https://docs.litellm.ai)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-or_PGlite-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![MCP](https://img.shields.io/badge/MCP-33_tools-111827)](https://modelcontextprotocol.io)
[![License: CC BY-NC-ND 4.0](https://img.shields.io/badge/License-CC%20BY--NC--ND%204.0-lightgrey)](LICENSE)

[Demo video](#-demo-video) · [Screenshots](#-screenshots) · [Example project](#-example-project-ratnasagar-lagoon-town) · [Features](#-features) · [Quick start](#-quick-start)

</div>

---

OpenArch3D keeps a building as **one structured, versioned, checked model** called a `BuildingSpec`, not as separate drawings and pictures. Your hands in the editor, the assistant in the chat and outside agents over MCP all change that same model, and the plan, the 3D view, the walkthrough, the drawings and the film are all made from it.

> Words and photos → Checked plan → 3D model → Furniture and paint → Services → Walkthrough → Drawings and films

> [!IMPORTANT]
> Plans, costs, engineering and pictures are early drafts. A licensed professional must check a design before anything is built.

---

## 🎬 Demo Video

<!-- When the video is on YouTube, put its address in place of the line below:
[![Watch the OpenArch3D demo](docs/screenshots/demo-video.jpg)](https://www.youtube.com/watch?v=VIDEO_ID) -->
![OpenArch3D demo video, coming soon](docs/screenshots/demo-video.jpg)

---

## 📸 Screenshots

Most of these show **Ratnasagar Lagoon Town**, a fictional project that comes with this repository: see [Example Project](#-example-project-ratnasagar-lagoon-town).

### 🌆 The Town

<p align="center"><img src="docs/screenshots/lagoon-town/lagoon.jpg" width="100%" alt="The lagoon, the towers and the giant wheel" /><br /><sub><b>The lagoon, the towers and the giant wheel</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/sunset.jpg" width="100%" alt="Sunset over the water" /><br /><sub><b>Sunset over the water</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/town.jpg" width="100%" alt="Streets, mansions and gardens" /><br /><sub><b>Streets, mansions and gardens</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/towers.jpg" width="100%" alt="Three towers and the palace hotel" /><br /><sub><b>Three towers and the palace hotel</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/beach.jpg" width="100%" alt="The beach" /><br /><sub><b>The beach</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/promenade.jpg" width="100%" alt="The promenade and its fountains" /><br /><sub><b>The promenade and its fountains</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/street.jpg" width="100%" alt="A street to walk or drive" /><br /><sub><b>A street to walk or drive</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/temple.jpg" width="100%" alt="The Lotus Temple" /><br /><sub><b>The Lotus Temple</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/eye.jpg" width="100%" alt="The giant wheel, which can be ridden" /><br /><sub><b>The giant wheel, which can be ridden</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/coaster.jpg" width="100%" alt="Riding the roller coaster" /><br /><sub><b>Riding the roller coaster</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/monorail.jpg" width="100%" alt="Riding the monorail" /><br /><sub><b>Riding the monorail</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/night.jpg" width="100%" alt="The town at night" /><br /><sub><b>The town at night</b></sub></p>

### 🏡 The Home, Outside and In

<p align="center"><img src="docs/screenshots/lagoon-town/house-front.jpg" width="100%" alt="Lagoon House from the street" /><br /><sub><b>Lagoon House from the street</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/house-pool.jpg" width="100%" alt="Its terrace and pool" /><br /><sub><b>Its terrace and pool</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/house-night.jpg" width="100%" alt="The same terrace at night" /><br /><sub><b>The same terrace at night</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/top-view.jpg" width="100%" alt="Top view: the roof lifts off" /><br /><sub><b>Top view: the roof lifts off</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/hall.jpg" width="100%" alt="Entrance hall" /><br /><sub><b>Entrance hall</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/living.jpg" width="100%" alt="Living room" /><br /><sub><b>Living room</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/dining.jpg" width="100%" alt="Dining room" /><br /><sub><b>Dining room</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/kitchen.jpg" width="100%" alt="Kitchen" /><br /><sub><b>Kitchen</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/cinema.jpg" width="100%" alt="Home cinema" /><br /><sub><b>Home cinema</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/lounge.jpg" width="100%" alt="Family lounge" /><br /><sub><b>Family lounge</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/master.jpg" width="100%" alt="Main bedroom" /><br /><sub><b>Main bedroom</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/dressing.jpg" width="100%" alt="Dressing room" /><br /><sub><b>Dressing room</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/bath.jpg" width="100%" alt="Marble bathroom" /><br /><sub><b>Marble bathroom</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/bedroom-coral.jpg" width="100%" alt="A bedroom by the water" /><br /><sub><b>A bedroom by the water</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/bedroom-map.jpg" width="100%" alt="A bedroom for a traveller" /><br /><sub><b>A bedroom for a traveller</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/phone.jpg" width="100%" alt="What a buyer opens from one link, on a phone" /><br /><sub><b>What a buyer opens from one link, on a phone</b></sub></p>

### ✏️ Start, Edit, Paint and Furnish

<p align="center"><img src="docs/screenshots/01-main-page.jpg" width="100%" alt="Main page: a real flat builds itself" /><br /><sub><b>Main page: a real flat builds itself</b></sub></p>

<p align="center"><img src="docs/screenshots/02-start.jpg" width="100%" alt="Home: what would you like to build?" /><br /><sub><b>Home: what would you like to build?</b></sub></p>

<p align="center"><img src="docs/screenshots/03-edit-3d.jpg" width="100%" alt="Plan &amp; edit, with the assistant beside the model" /><br /><sub><b>Plan &amp; edit, with the assistant beside the model</b></sub></p>

<p align="center"><img src="docs/screenshots/04-plan-and-3d.jpg" width="100%" alt="3D and plan, side by side" /><br /><sub><b>3D and plan, side by side</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/walls.jpg" width="100%" alt="Draw walls, add doors, rename rooms" /><br /><sub><b>Draw walls, add doors, rename rooms</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/paint.jpg" width="100%" alt="Paint: any colour, wood, tile, stone and brick" /><br /><sub><b>Paint: any colour, wood, tile, stone and brick</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/furniture.jpg" width="100%" alt="Furniture, and your own 3D model (GLB)" /><br /><sub><b>Furniture, and your own 3D model (GLB)</b></sub></p>

<p align="center"><img src="docs/screenshots/11-township.jpg" width="100%" alt="Township map: plots, roads and outdoor items" /><br /><sub><b>Township map: plots, roads and outdoor items</b></sub></p>

<p align="center"><img src="docs/screenshots/12-3d-model.jpg" width="100%" alt="3D model of a two-bedroom flat" /><br /><sub><b>3D model of a two-bedroom flat</b></sub></p>

<p align="center"><img src="docs/screenshots/13-walkthrough.jpg" width="100%" alt="Walkthrough of the same flat" /><br /><sub><b>Walkthrough of the same flat</b></sub></p>

### ⚡ Services

<p align="center"><img src="docs/screenshots/lagoon-town/electric.jpg" width="100%" alt="Electrical wiring, each circuit in its own colour" /><br /><sub><b>Electrical wiring, each circuit in its own colour</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/water.jpg" width="100%" alt="Cold, hot, waste and vents" /><br /><sub><b>Cold, hot, waste and vents</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/ac.jpg" width="100%" alt="Air conditioning and ventilation" /><br /><sub><b>Air conditioning and ventilation</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/solar.jpg" width="100%" alt="Solar panels on the roof" /><br /><sub><b>Solar panels on the roof</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/data.jpg" width="100%" alt="Data, CCTV and security" /><br /><sub><b>Data, CCTV and security</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/fire.jpg" width="100%" alt="Fire safety and the way out" /><br /><sub><b>Fire safety and the way out</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/tanks.jpg" width="100%" alt="Tanks and pumps" /><br /><sub><b>Tanks and pumps</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/all-services.jpg" width="100%" alt="Every service together" /><br /><sub><b>Every service together</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/services-walk.jpg" width="100%" alt="Walk through the services, room by room" /><br /><sub><b>Walk through the services, room by room</b></sub></p>

<p align="center"><img src="docs/screenshots/17-dark.jpg" width="100%" alt="The same in dark mode" /><br /><sub><b>The same in dark mode</b></sub></p>

### 📐 Checks, Drawings and Files

<p align="center"><img src="docs/screenshots/lagoon-town/structure.jpg" width="100%" alt="Structure: columns, beams and footings" /><br /><sub><b>Structure: columns, beams and footings</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/codes.jpg" width="100%" alt="Building rules, room by room" /><br /><sub><b>Building rules, room by room</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/cost.jpg" width="100%" alt="Cost and quantities" /><br /><sub><b>Cost and quantities</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/files.jpg" width="100%" alt="Files to export" /><br /><sub><b>Files to export</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/drawing-plan.jpg" width="100%" alt="Drawing set: plan with dimensions" /><br /><sub><b>Drawing set: plan with dimensions</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/drawing-elevations.jpg" width="100%" alt="Drawing set: elevations" /><br /><sub><b>Drawing set: elevations</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/drawing-sections.jpg" width="100%" alt="Drawing set: sections" /><br /><sub><b>Drawing set: sections</b></sub></p>

<p align="center"><img src="docs/screenshots/lagoon-town/drawing-electrical.jpg" width="100%" alt="Drawing set: electrical layout" /><br /><sub><b>Drawing set: electrical layout</b></sub></p>

---

## 🌴 Example Project: Ratnasagar Lagoon Town

[`examples/09-lagoon-town/spec.json`](examples/09-lagoon-town/spec.json) is the whole project in one file: a five-bedroom, two-floor home with twenty furnished rooms, eleven more mansions, three towers, a palace hotel, a lagoon with a beach, a temple, a giant wheel, a carousel, a roller coaster and a monorail.

To open it:

1. Start the studio ([Quick Start](#-quick-start)) and sign in
2. On the projects page, press **Import spec** and choose that file. No AI key is needed
3. Open **3D Views › Walkthrough** and walk in, or try the map, the plan, paint and furniture

> [!NOTE]
> The town and its name are invented. It was designed with a strong AI model over many rounds of looking at pictures and correcting them, so the first result from a prompt of your own will be simpler. Its wiring and plumbing are left undone on purpose: connect an AI, open **Services** and ask for them.

More examples, from a 40 m² studio to a 20-storey tower, are in [examples/](examples/README.md).

---

## ✨ Features

### 💬 One Assistant

- **Your own words**: English, Hindi, Marathi or Hinglish, typed or spoken, with photos, sketches or a floor plan attached
- **Asks when it matters**, then designs; a layout solver places the walls, so the plan is not guessed by a model
- **Changes anything by request**: "make the kitchen bigger", "tile the bathroom walls", "put four hydrants along Main road"
- **Finds its own tools**: the assistant works through the same MCP tools that outside agents use

### 🏠 Plan & Edit

- 3D, plan, or both side by side, with solid, white, see-through and line styles, and cuts through the building
- Draw and move walls, add doors and windows, rename rooms; a change that would break the plan is refused with the reason
- Undo and redo, named versions and comparison between them
- Checks for room sizes, corridors, door swings and ways out

### 🛋️ Furniture

- Over 100 pieces to drag onto the model or the plan; move, turn, resize and copy them
- Upload your own GLB models
- Outdoor items for townships: trees, benches, hydrants and more

### 🎨 Paint

- Any colour, by eye, by red, green and blue, or by hex code
- 38 surfaces: wood, tile, stone, brick, plaster and fabric
- One surface, all the walls of a room, or a ceiling, with a dropper and an eraser
- Each side of a wall is painted for the room that sees it, and looks the same in the walkthrough

### ⚡ Services

- Wiring, plumbing, air conditioning and more, routed along the walls and sized by Indian, US or European rules
- Real 3D pipes and cables with moving water and power; drag a run to a better place
- A walkthrough of the services on their own, one system at a time

### 📊 Engineering Reports

- Fire, lighting, solar, data and CCTV, structure, building codes and cost
- The AI proposes where devices go; the rules check and size them, and stand in when no AI is connected

### 🌆 Townships

- Plots, roads, parks, a school, trains and rides, from words and photos
- Walk or drive through streets with traffic and people, and go into the buildings designed in detail
- City networks: water, sewers, drains, power, streetlights, gas, telecom and waste

### 🚶 Walkthrough & Film

- Walk, fly or look from above in the browser, on a computer or a phone; doors open and stairs are climbed
- Time of day, weather and interior styles, and a guided showing
- **A tour or an advert from your own words**: "a 30 second advert for Reels at sunset". The AI plans the shots and the words, and your own 3D walkthrough is filmed, with titles and music. Townships too, with their traffic and rides moving
- Every film is kept, and nothing in it is invented: a price or a size is shown only when you or the plan gave it

### 🔗 Sharing

- A link for buyers and another for professionals; both can be withdrawn

### 📤 Export

| For | Files |
|---|---|
| **CAD** | DWG, DXF |
| **BIM** | IFC4 |
| **3D** | GLB |
| **Print** | PDF drawing set in the colours of the design, with schedules, elevations and sections |
| **City networks** | EPANET, SWMM, pandapower |

Finished files are kept. They are made again only when the design has changed.

### 🔐 Accounts & Security

- Each account's data is kept apart with Postgres row-level security
- AI keys are entered in Settings and stored encrypted; no model is named in the code
- Generated pages run in a sandbox, and shared files use signed links

---

## 🏗️ System Architecture

```mermaid
flowchart TB
  subgraph Clients
    Web["Studio web app<br/>React, three.js"]
    Agent["MCP clients<br/>stdio or HTTP"]
    Link["Shared links<br/>buyers, professionals"]
  end
  subgraph Server["Studio server (Hono)"]
    API["API, accounts, projects"]
    Loop["Assistant loop"]
    Tools["MCP router, 33 tools"]
    Orch["Orchestrator<br/>big briefs, part by part"]
  end
  subgraph Engine["Compilers and engines (no AI)"]
    Spec[("BuildingSpec")]
    Solve["Layout solver, checks"]
    Comp["Plan, 3D, PDF, CAD, IFC"]
    Eng["Services, engineering"]
    Tour["Walkthrough"]
  end
  Gate["LiteLLM gateway"] --> LLM["The AI provider you connect"]
  DB[("PGlite or Postgres")]
  Web --> API
  Link --> API
  Agent --> Tools
  API --> Loop --> Tools
  API --> Orch
  Loop --> Gate
  Orch --> Gate
  Tools --> Spec
  API --> Spec
  Spec --> Solve & Comp & Eng & Tour
  API --> DB
```

### From Words to a Walkthrough

```mermaid
sequenceDiagram
  actor You
  participant A as Assistant
  participant S as Layout solver
  participant M as BuildingSpec
  participant C as Compilers
  You->>A: "A two-bedroom flat of 90 m²"
  A->>S: Rooms, sizes, wishes
  S->>M: Walls, doors, windows
  M->>M: Checks: sizes, doors, ways out
  M->>C: Plan, 3D, drawings, walkthrough
  C-->>You: See it, change it, walk through it
  You->>M: Move a wall, paint, add furniture
  M->>C: Everything follows
```

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| **Web app** | React 19, TypeScript, Vite 8, three.js |
| **Server** | Node.js 22+, Hono |
| **AI gateway** | LiteLLM, started by the studio; any provider or a local model |
| **Agents** | Model Context Protocol, over stdio or HTTP |
| **Database** | PGlite in a folder, or PostgreSQL 17 |
| **Geometry** | Manifold (cuts), glTF Transform with Draco, our own 2D and 3D compilers |
| **Files** | PDF, DXF, DWG, IFC4, GLB |
| **Film** | The walkthrough itself, in headless Chrome (WebCodecs) |
| **Install** | Docker Compose, or Node.js alone |
| **Repository** | pnpm workspaces, Turborepo, Vitest, ESLint, GitHub Actions |

---

## 🚀 Quick Start

### With Docker (nothing else to install)

```bash
git clone https://github.com/narender-rk10/OpenArch3D.git
cd OpenArch3D
docker compose up -d   # the first time builds the image, which takes some minutes
```

Open [http://localhost:3200](http://localhost:3200), create an account, and add an AI provider's key under **Settings**. That is all: the studio, the AI gateway and a PostgreSQL database are inside.

- Projects, files and keys are kept in Docker volumes, through restarts and updates. `docker compose down -v` deletes them.
- To update: `git pull`, then `docker compose up -d --build`.
- To let other computers in, set `STUDIO_BIND=0.0.0.0` and `OPENARCH3D_PUBLIC_URL` in `.env`.
- Give it 4 GB of memory, or 8 GB for large towns and films. Pictures are made one job at a time, by a Chrome that takes about 1.5 GB, so several people can work at once: with five asking in the same moment, the first had pictures of a home after 22 seconds and the last after 94.
- Without a graphics card, one picture of a large town takes one to four minutes. The final check stops after 8 minutes, with the views that say most.
- Films are drawn without a graphics card in Docker, at 720p and slowly. The installation below uses the graphics card, at 1080p.

### Without Docker: prerequisites

- Node.js 22 or later
- Optional: [uv](https://docs.astral.sh/uv) and about 700 MB of disk, for the AI gateway
- Google Chrome, to make films and for the AI to look at pictures of its own designs. Without it, the rest still works

### 1. Clone and install

```bash
git clone https://github.com/narender-rk10/OpenArch3D.git
cd OpenArch3D
corepack enable        # once; this repository pins its pnpm version
pnpm install
pnpm build
```

### 2. Start

```bash
pnpm studio            # http://127.0.0.1:3200
```

Data is kept in `.data/`: the database there is PostgreSQL itself, run inside the studio (PGlite), so it lasts through restarts and needs no server. Editing, viewing, painting and exporting work right away.

### 3. Connect an AI

Reading a brief needs an AI model. Every provider is reached through one program on your own machine, LiteLLM:

```bash
pnpm litellm:install   # once
pnpm studio            # starts LiteLLM too
```

Then open **Settings** in the studio and add your provider's key. Its models are listed live, so new ones appear by themselves.

### 4. First steps

1. Create an account and choose what to start with: a room, a flat, a house, a tower or a township
2. Write what you want, and add photos if you have them
3. Open **Model › Plan & edit** and move something, then try **Paint** and **Furniture**
4. Open **3D Views › Walkthrough** and walk in

[docs/user-journey.md](docs/user-journey.md) walks through every step.

### 5. (Optional) Connect an MCP client

```bash
pnpm mcp               # over stdio, for a local client: run it from this folder as the client's command
pnpm mcp --http        # at /mcp; needs OPENARCH3D_API_TOKEN
pnpm mcp:smoke         # a whole conversation against the real router
```

These read `.env`. Without the studio running, start the gateway with `pnpm litellm`. Tools that need no model, such as `compile_plan`, `build_3d` and `export_pdf`, work without one.

---

## 🔧 Environment Variables

Everything has a default. [.env.example](.env.example) explains them all.

| Variable | What it does |
|---|---|
| `OPENARCH3D_SIGNING_KEY` | Signs links and locks the AI keys saved in Settings. The studio makes and keeps its own when unset; changing it means entering the keys again |
| `LITELLM_MASTER_KEY` | The gateway's own password: a long random string that starts with `sk-`. Made for you when unset |
| `OPENARCH3D_LLM_MODEL` | The model used until somebody chooses another in the studio |
| `OPENARCH3D_DATABASE_URL` | A Postgres server in place of the built-in database |
| `OPENARCH3D_STUDIO_PORT` | The studio's port |
| `OPENARCH3D_PUBLIC_URL` | The address people reach the server at, used in links |
| `OPENARCH3D_API_TOKEN` | Required for MCP over HTTP |
| `OPENARCH3D_BLENDER_PATH` | Optional: Blender, for still renders asked for by outside agents. Films do not use it |
| `CHROME_PATH` | Google Chrome or Chromium, if it is not found by itself |
| `OPENARCH3D_BUILD_BUDGET` | Model calls one build may make |

For another PostgreSQL server, set `OPENARCH3D_DATABASE_URL`. Docker Compose brings its own.

---

## 📁 Project Structure

```
OpenArch3D/
├── apps/
│   └── studio/              # the web app: React in web/, Hono in server/
├── packages/
│   ├── spec/                # the BuildingSpec: schema, validation, migration, comparison
│   ├── solver/              # rooms to walls and openings; checks hand edits
│   ├── validate/            # design checks and building code profiles
│   ├── compiler-2d/         # walls, rooms, dimensions, SVG and DXF
│   ├── compiler-3d/         # the 3D scene, cuts, materials, GLB
│   ├── compiler-pdf/        # drawing set, schedules, costs
│   ├── compiler-cad/        # the drawing set for CAD
│   ├── compiler-ifc/        # IFC4 for Revit, ArchiCAD and BlenderBIM
│   ├── services/            # wiring, plumbing, AC and city networks
│   ├── engineering/         # fire, lighting, solar, data, structure, codes, cost
│   ├── tour/                # the walkthrough
│   ├── assets/              # furniture, surfaces, finishes, sounds
│   ├── media/               # pictures of the walkthrough, for the AI to check
│   ├── render-client/       # Still renders
│   ├── mcp-router/          # the MCP tools, the assistant, the AI layer
│   ├── orchestrator/        # big briefs, planned and built part by part
│   ├── integrator/          # puts the parts of a build together
│   ├── db/                  # accounts, projects, versions, chat
│   └── cli/                 # the command line
├── examples/                # projects to open and test with, from a studio flat to the lagoon town
├── scripts/                 # studio, gateway, fixtures and browser checks
└── docs/                    # user journey, decisions, screenshots
```

[CHANGELOG.md](CHANGELOG.md) has one line for every feature, and [docs/decisions.md](docs/decisions.md) explains the choices made.

---

## 🔬 Testing

```bash
pnpm lint              # types and ESLint
pnpm test              # unit and acceptance tests
pnpm build:fixtures    # rebuild examples/ and fail if anything changed
pnpm e2e:tour          # walkthroughs in headless Chrome
pnpm e2e:studio [dir]  # the whole app in Chrome, with screenshots
```

GitHub Actions runs the first two, the build, the fixtures, the walkthroughs and the Docker image. More commands:

```bash
pnpm update:fixtures   # accept an intended change to the examples
pnpm tour <example>    # one walkthrough as a single HTML file
pnpm cli <command>     # init, build, export, tour, serve, lint
pnpm rename <name>     # change the project's name everywhere
```

---

## 🗺️ Roadmap

- S3-compatible storage for hosted servers
- A spoken voice for films
- Kitchens and bathrooms with the same detail as the other rooms
- Lighter street views of very tall towers

---

## 📄 License

Copyright (c) 2026 Narender Keswani. Licensed under
[Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International](https://creativecommons.org/licenses/by-nc-nd/4.0/)
(CC BY-NC-ND 4.0). See [LICENSE](LICENSE).

- ✅ Share: copy and redistribute in any medium or format
- ✅ Attribution: credit Narender Keswani and link to [this repository](https://github.com/narender-rk10/OpenArch3D)
- ❌ NonCommercial: no commercial use
- ❌ NoDerivatives: no modified distributions
