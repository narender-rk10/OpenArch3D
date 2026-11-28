# The user journey, end to end

One server, the studio (`pnpm studio`, http://127.0.0.1:3200), serves every step below: the web app,
the chat, the walkthroughs, and the links sent to architects and buyers. `scripts/e2e-studio.ts`
walks the whole journey in real Chrome (software rendering) and checks each step.

There are two people in it. The **seller** is an architect, builder, developer or agent who uses
the studio. The **buyer** is the person the seller wants to win. The buyer only ever opens a link.

The project's steps run across its top: Brief, Options, Plan, Design, 3D, Tour, Video & marketing, Export, with Parts, Edit and Scene beside them. Each step can be done in three ways, as every feature can: from the page, from the chat, and from
the walkthrough's own toolbox.

## Seller

| # | Step | Where | In the chat |
|---|------|-------|-------------|
| 1 | **Sign up** and land on the home page. | Home | |
| 2 | **Describe what to build**, from one room to a city: words, pictures you like, a sketch or a plan. Pick a scope chip and add details, or let the AI decide; pick a starter style. | Home start box (Build it), or Brief, the project's first step | "design a Japandi villa like these photos", with pictures |
| 2a | **Watch it being designed**: the layout, then every interior type, each exterior, the garden or parks and the marketing words, in parallel, each with its picture and score as it arrives. Redo any part with a word of what to change. | Design step | "make the kitchen darker", "redo the garden" |
| 2b | **Compare options**: the same rooms laid out two to five ways, A to E; keep one. | Options step | "show me other layouts" |
| 3 | **Read the plan**: every room with its size, the doors and windows, and what was assumed. Fix anything unclear. | Plan tab; Edit tab to move walls by hand | "make the kitchen bigger" |
| 4 | **See it in 3D**: furnished, with daylight. Set the weather and time of day. | 3D tab | "show it at sunset", "make it rainy" |
| 5 | **Walk through it**: WASD and the mouse, or touch; doors, stairs and lift; outside onto the street. | Tour tab | "make me a walkthrough" |
| 6 | **Look at it every way**: Walk, Fly, Top view (roof off, floor by floor), Clay. | The walkthrough's top bar (1, 2, 3, C) | "top view", "fly over it", "clay model" |
| 7 | **Try the interior styles**: as designed, Modern, Scandinavian, Warm luxury. A preview only. | The walkthrough's Style (Y) | "show it in Scandinavian style" |
| 8 | **Watch the showing**: up to the door, every room with its size and a selling point, then up above the home, to soft music. | ▶ Start tour in the walkthrough (Enter) or the Tour tab | "give me a tour" |
| 8a | **Build the area round it**: roads, plots, a metro or rail line, other buildings; or a real place from the map. Design any building on a plot and walk out of its door into the streets: cars and buses keep to their lanes and stop at signals, people walk the footpaths, trains run their line. Get into a car and drive it. | Parts tab (the area); walkthrough Drive (F) | "a township with 6 towers, a park and a metro line", "import Baner, Pune from the map", "drive" |
| 8c | **Open it in World**: the whole project on a plot in the middle of an endless city, with mountains and sea round it, to walk, fly and drive round. The visit is saved on its own, apart from your World sandbox. World is also on the home page, to build in freely. | Tour tab, Open in World; home page, World | "open it in the world", "put it in a city" |
| 8b | **Talk to the walkthrough**: "go to the kitchen", "walk", "stop", "open the door", "upstairs", "go outside", "drive", "give me a tour", "top view". The chat has a microphone too. | Walkthrough Voice (V); the mic by the chat box | Every request can be spoken |
| 9 | **Add the selling details**: headline, address, price, contact. They also open the buyer's walkthrough. | Marketing tab | "write me a headline" (the price and contact are never invented) |
| 10 | **Make marketing**: realistic pictures, flyer, posts, an infographic (plan, room sizes, features, nearby places), and videos (a captioned walkthrough, or a 15 or 30 second advert, wide, tall or square). Videos are the real-time 3D model, not a photo-real film. | Marketing tab | "make a flyer", "make a 30 second video for Instagram" |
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
| Price and contact | Never | From the Marketing tab |
| Chat, account, versions | Never | Never |
| Lasts | 30 days, or until withdrawn | 30 days, or until withdrawn |
| Shows | The latest saved design | The latest saved design |

## Not in the journey yet


- A tour for an area with no rooms to show, such as a township before its buildings are designed: buyers explore it themselves, and a fly-over showing would suit it better.
- A photo-real video. Videos are the real-time model.
- A time-of-day slider for buyers. Weather and time are chosen by the seller in the chat.
- The buyer's styles are a preview. A seller cannot yet save a style to the design.
- Telling the seller when a buyer opens the link, or how long they stayed.
