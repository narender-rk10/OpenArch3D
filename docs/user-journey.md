# The user journey, end to end

One server, the studio (`pnpm studio`, http://127.0.0.1:3200), serves every step below: the web app,
the chat, the walkthroughs, and the links sent to architects and buyers. `scripts/e2e-studio.ts`
walks the whole journey in real Chrome (software rendering) and checks each step.

There are two people in it. The **seller** is an architect, builder, developer or agent who uses
the studio. The **buyer** is the person the seller wants to win. The buyer only ever opens a link.

The project's steps run across its top: Map, Model (Brief, Plan & edit, Design, Scene), Services, Utilities, 3D Views and Export; only what the project has is shown. Each step can be done in three ways, as every feature can: from the page, from the chat, and from
the walkthrough's own toolbox.

## Seller

| # | Step | Where | In the chat |
|---|------|-------|-------------|
| 1 | **Read the main page** (F-273), where an example flat builds itself, then **sign up** and land on your projects. | Home | |
| 2 | **Describe what to build**, from one room to a city: words, pictures you like, a sketch or a plan. Choose what to start with: Room, Flat, House, Tower or Map, with everything else under More types (F-259). One thing is enough; more is added later. Add details and pick a starter style. A Map only asks for the place, and opens on it. | Home start box (Build it); inside a project, the assistant, with styles and examples to add from Brief (F-232) | "design a Japandi villa like these photos", with pictures |
| 2a | **Watch it being designed**: the layout, then every interior type, each exterior, the garden or parks, in parallel, each with its picture and score as it arrives. Redo any part with a word of what to change. | Design step | "make the kitchen darker", "redo the garden" |
| 2b | **Compare options**: the same rooms laid out two to five ways, A to E; keep one. | Chat only (F-221) | "show me other layouts" |
| 3 | **Read the plan**: every room with its size, the doors and windows, and what was assumed. Fix anything unclear. | Model › Plan & edit, Drawing & checks | "make the kitchen bigger" |
| 3+ | **Edit the model** (F-235, F-236), on the same page: walls drawn point by point, and walls, doors, windows and rooms moved, added, sized and taken out on the 3D model or the plan, with sections, styles and the services inside it. Each change is checked. | Model › Plan & edit | "move the kitchen wall 30 cm north" |
| 4 | **See it in 3D**: furnished, with daylight. Set the weather and time of day. | 3D tab | "show it at sunset", "make it rainy" |
| 5 | **Walk through it**: WASD and the mouse, or touch; doors, stairs and lift; outside onto the street. | Tour tab | "make me a walkthrough" |
| 6 | **Look at it every way**: Walk, Fly, Top view (roof off, floor by floor), Clay. | The walkthrough's top bar (1, 2, 3, C) | "top view", "fly over it", "clay model" |
| 7 | **Try the interior styles**: as designed, Modern, Scandinavian, Warm luxury. A preview only. | The walkthrough's Style (Y) | "show it in Scandinavian style" |
| 8 | **Watch the showing**: up to the door, every room with its size and a selling point, then up above the home, to soft music. | ▶ Start tour in the walkthrough (Enter) or the Tour tab | "give me a tour" |
| 8a | **Build the area round it**: roads, plots, a metro or rail line, other buildings, parks and rides, from words and photos. Design any building on a plot and walk out of its door into the streets: cars and buses keep to their lanes and stop at signals, people walk the footpaths, trains run their line. Get into a car and drive it, or ride the wheel and the train (F-280). The AI draws the other buildings to match the photos, and up to three can be walked into (F-261). | Map page (Add, or choose a plot); walkthrough Drive (F), Ride (R) | "a township with 6 towers, a park and a metro line", "add a merry-go-round to the park", "drive" |
| 8b | **Talk to the walkthrough**: "go to the kitchen", "walk", "stop", "open the door", "upstairs", "go outside", "drive", "ride the giant wheel", "get off", "give me a tour", "top view". The chat has a microphone too. | Walkthrough Voice (V); the mic by the chat box | Every request can be spoken |
| 8c | **Film** (F-277): say what you want, a tour or an advert of a home, a building or a township, with its length, mood, light and shape. The AI plans the shots and the words, and the design's own walkthrough is filmed, with titles and music (F-279). Prices and sizes come only from you and the plan. Every film is kept. | 3D Views → Walkthrough film | "make a calm tour with soft music", "a 30 second tall advert for Reels at sunset" |
| 8d | **Arrange the furniture** (F-269, Model › Furniture): drag a piece from the list onto the model or the plan, or upload a GLB model of your own; move, turn, size, copy and remove it, with undo. The furniture put in automatically can be moved too. It shows on the 3D model, in the walkthrough and in the film. | Model → Plan & edit → Furniture | "add a piano to the living room", "move the desk to bedroom 2", "remove the armchair" |
| 8d+ | **Paint it** (F-274, Model › Paint): pick any colour (by eye, RGB or hex) or a surface such as oak, marble or brick, then click a wall, floor, door or window, a whole room's walls, or its ceiling. The dropper takes a colour up, the eraser takes paint off. | Model › Paint | "Tile the bathroom walls", "paint the living room sage" |
| 8d+ | **Put things outdoors** (F-272): drag trees, benches, hydrants or your own GLB models onto a township's map; move, turn and size them there. | Map › Add items | "Put four hydrants along Main road" |
| 8e | **One Services page** (F-234, F-237): wiring, pipes, ducts and devices as real 3D parts inside a see-through building, and on the plan, by system and floor. Click one for its size, drag it to move it, add or take out a point; everything is sized and checked again. | Services › Electrical wiring, Plumbing, or AC & more (F-264) | "show the services in 3D", "move the kitchen sink to the north wall" |
| 8f | **Wiring and plumbing engineering** (F-207, F-228): voltage drop on every circuit, phase balance, fault level and a single-line diagram; a plumbing riser diagram and each trap's distance from its vent; all sized to the country's own tables as the AI gives them, with their source, or the cited set. | Services › Pipes & wiring (the Engineering card under the model) | "is the voltage drop OK?", "balance the phases", "are any traps too far from the vent?" |
| 8g | **Elevations, sections and CAD files** (F-230, F-231): four elevations and two sections drawn from the 3D model, in the PDF drawing set after the plans; and the whole set as one DWG or DXF for AutoCAD, with dimensions, doors, windows and services on their own layers. | Export › Drawing set (PDF); Export › CAD drawings | "make the drawing set", "give me a DWG for AutoCAD" |
| 9 | **Give the selling details**: headline, address, price, contact. The buyer's walkthrough opens on them, and an advert film can show them. | The assistant (F-233) | "the price is 1.25 crore, call Asha on …", "write me a headline" (the price and contact are never invented) |
| 10 | **Export**: the PDF set in the colours of the design (F-275), CAD, IFC and 3D files. Each is kept, with the day it was made, and is made again only when the design has changed (F-276). | Export | "make the drawing set" |
| 11 | **Share with a professional**: drawings, CAD, a BIM model (IFC) and the walkthrough, with no price or chat. | Export step, Share with an architect; Create IFC | "export it for Revit" |
| 12 | **Share with buyers**: one link to send. It is seen only once, can be made again, and can be withdrawn. | Tour tab, Share with buyers | "share it with a buyer" |
| 13 | **Keep versions**: name them and compare them; every change is kept. | Versions in the top bar | "compare with yesterday's version" |

## Buyer

| # | Step | What they see |
|---|------|---------------|
| 1 | **Open the link** (`/view/…`) on a phone or computer, with no account. | The walkthrough fills the screen |
| 2 | **Welcome screen** over the home turning slowly outside. | Name, tagline, address, price, bedrooms, bathrooms and area, contact links; ▶ Start the tour, or Walk around yourself |
| 3 | **The showing**. | From the street to the door, each room with its size in m² and sq ft and one thing worth noticing, then the whole home from above. Music, with a mute button. Stop at any time and walk on from there |
| 4 | **Explore**. | Walk, Fly, Top view (tap a room to go in), Clay, Style, Voice; the streets, cars and trains round it; photos of a view. Nothing they do changes the design: no adding objects and no AI pictures |
| 5 | **Get in touch**. | The contact stays in a corner: tap to call or write |

## What each link shows

| | Professional link (`/shared/…`) | Buyer link (`/view/…`) |
|---|---|---|
| Plans, areas, drawings, CAD | Yes | No |
| Walkthrough | In the page | The whole screen, opening on the welcome screen |
| Price and contact | Never | As you told the assistant |
| Chat, account, versions | Never | Never |
| Lasts | 30 days, or until withdrawn | 30 days, or until withdrawn |
| Shows | The latest saved design | The latest saved design |

## Not in the journey yet


- A tour for an area with no rooms to show, such as a township before its buildings are designed: buyers explore it themselves, and a fly-over showing would suit it better.
- A time-of-day slider for buyers. Weather and time are chosen by the seller in the chat.
- The buyer's styles are a preview. A seller cannot yet save a style to the design.
- Telling the seller when a buyer opens the link, or how long they stayed.
