/**
 * F-208: the project's ribbon. Tabs along the top (Map, Model, Services, Utilities, Views, Export;
 * Services holds every building system and engineering report) and, under them, the active tab's tools in captioned groups. A tool either
 * opens a step of the project or sends a command to the open step (show the plan, show 3D, regroup…).
 */
import type { ReactNode } from 'react';

/** What the services and utilities steps listen for. */
export type RibbonCommandName = 'view-plan' | 'view-3d' | 'view-map' | 'regroup' | 'download' | 'engineering' | 'tour-guided' | 'tour-walk' | 'tour-full' | 'tour-share' | 'tour-newtab';
export const RIBBON_COMMAND = 'oa3d:ribbon-command';
export const sendRibbonCommand = (name: RibbonCommandName) => window.dispatchEvent(new CustomEvent<RibbonCommandName>(RIBBON_COMMAND, { detail: name }));

/** What a project has: a building, an area of roads and plots, or a scene written as code. */
export interface ProjectKinds {
  building: boolean;
  area: boolean;
  scene: boolean;
  /** F-219: designed part by part by the AI, so the Design step has its record to show. */
  designed: boolean;
  /** F-242: nothing built yet, so the Brief step has ideas to start from. */
  empty: boolean;
}
type Needs = keyof ProjectKinds;

interface Tool {
  /** What the project must have; of a list, any one. */
  needs?: Needs | readonly Needs[];
  label: string;
  title: string;
  icon: keyof typeof ICONS;
  /** A step of the project to open, or a command for the open one. */
  to?: string;
  command?: RibbonCommandName;
}
interface Group {
  caption: string;
  tools: Tool[];
  /** Only on these steps. */
  on?: string[];
}
const fits = (needs: Tool['needs'], has: ProjectKinds | null) => !needs || !has || [needs].flat().some((n) => has[n as Needs]);
export interface RibbonTab {
  key: string;
  label: string;
  needs?: Needs;
  /** The steps it covers: the tab is shown open when one of them is. */
  steps: string[];
  groups: Group[];
}

/** The Services page on each of its systems, and with all of them together. */
const SERVICE_STEPS = ['electrical', 'plumbing', 'mechanical', 'services-3d'];

export const RIBBON: RibbonTab[] = [
  {
    // F-259: the map and everything on it, on a page that needs no tools of its own.
    key: 'map',
    label: 'Map',
    steps: ['map'],
    groups: [],
  },
  {
    key: 'model',
    label: 'Model',
    steps: ['brief', 'plan', 'design', 'scene'],
    groups: [
      {
        caption: 'Start',
        tools: [
          { label: 'Brief', title: 'What is to be built: rooms, sizes and wishes', icon: 'brief', to: 'brief', needs: 'empty' },
        ],
      },
      {
        caption: 'Plan',
        tools: [
          { label: 'Plan & edit', title: 'The building in 3D and on the plan: look at it, change it by hand, and read its checks and areas', icon: 'plan', to: 'plan', needs: 'building' },
        ],
      },
      {
        caption: 'Design',
        tools: [
          { label: 'Design', title: 'Finishes, furniture and the parts designed by the AI', icon: 'design', to: 'design', needs: 'designed' },
          { label: 'Scene', title: 'The 3D scene written as code', icon: 'code', to: 'scene', needs: 'scene' },
        ],
      },
    ],
  },
  {
    // One tab for the building's services and its engineering: each system and report is a tool under it.
    key: 'services',
    label: 'Services',
    needs: 'building',
    // F-264: wiring and plumbing are a tab each. One page draws them all (F-237).
    steps: [...SERVICE_STEPS, 'services', 'fire', 'lighting', 'solar', 'lowvoltage', 'structure', 'codes', 'cost'],
    groups: [
      {
        caption: 'Design',
        tools: [
          { label: 'Electrical wiring', title: 'Every circuit, socket, switch, light and the board, in 3D or on the plan: see them and change them', icon: 'bolt', to: 'electrical' },
          { label: 'Plumbing', title: 'Hot and cold water, waste pipes, drains and fixtures, in 3D or on the plan: see them and change them', icon: 'drop', to: 'plumbing' },
          { label: 'AC & more', title: 'Air conditioning, ducts, gas, tanks and the other systems, or everything together', icon: 'wind', to: 'mechanical' },
        ],
      },
      {
        caption: 'Reports',
        tools: [
          { label: 'Fire', title: 'Escape routes, detectors, sprinklers and extinguishers', icon: 'flame', to: 'fire' },
          { label: 'Lighting', title: 'Light levels, luminaires and their energy', icon: 'bulb', to: 'lighting' },
          { label: 'Solar', title: 'Roof panels, yearly yield and how much of the use they cover', icon: 'sun', to: 'solar' },
          { label: 'Data & CCTV', title: 'Data outlets, Wi-Fi, cameras, readers and alarms', icon: 'camera', to: 'lowvoltage' },
        ],
      },
      {
        caption: 'Engineering',
        tools: [
          { label: 'Structure', title: 'Columns, beams, slab and footings, with their quantities', icon: 'frame', to: 'structure' },
          { label: 'Codes', title: 'The plan checked against the country’s building rules', icon: 'check', to: 'codes' },
          { label: 'Cost', title: 'Quantities and a priced bill, from rates you can change', icon: 'coin', to: 'cost' },
        ],
      },
    ],
  },
  {
    key: 'utilities',
    label: 'Utilities',
    needs: 'area',
    steps: ['utilities'],
    groups: [
      {
        caption: 'View',
        tools: [
          { label: 'Map', title: 'The networks under the roads, on the map', icon: 'map', command: 'view-map' },
          { label: '3D', title: 'The networks in 3D, at their depths', icon: 'cube', command: 'view-3d' },
        ],
      },
      { caption: 'Output', tools: [{ label: 'Map', title: 'Download the utilities map', icon: 'download', command: 'download' }] },
    ],
  },
  {
    key: 'views',
    label: '3D Views',
    steps: ['3d', 'tour', 'services-walk', 'photos', 'marketing'],
    groups: [
      {
        caption: 'See it',
        tools: [
          { label: '3D model', title: 'The model, to orbit round', icon: 'cube', to: '3d' },
          { label: 'Walkthrough', title: 'Walk, drive or fly through it', icon: 'walk', to: 'tour' },
          { label: 'Services walk', title: 'Walk among the pipes, cables and ducts, one service at a time, and the networks under the streets', icon: 'pipes', to: 'services-walk', needs: ['building', 'area'] },
          { label: 'Photo-real', title: 'Realistic pictures and a walkthrough film, made in Blender', icon: 'camera', to: 'photos', needs: 'building' },
        ],
      },
      {
        caption: 'Walkthrough',
        on: ['tour'],
        tools: [
          { label: 'Free walk', title: 'Walk where you like', icon: 'walk', command: 'tour-walk' },
          { label: 'Guided', title: 'Room by room, with its size and finishes', icon: 'route', command: 'tour-guided' },
          { label: 'Full screen', title: 'Fill the screen with the walkthrough. Esc comes back.', icon: 'expand', command: 'tour-full' },
          { label: '360° tour', title: 'Look round each room in a realistic 360° picture and go through the doors, made in Blender', icon: 'pano', to: 'photos' },
          { label: 'Film in Blender', title: 'A realistic walkthrough film through every room, made in Blender', icon: 'film', to: 'photos' },
        ],
      },
      {
        caption: 'Share',
        on: ['tour'],
        tools: [
          { label: 'Share with buyers', title: 'A link for buyers: the walkthrough on any phone or computer, opening on a welcome screen with the price and your contact', icon: 'share', command: 'tour-share' },
          { label: 'New tab', title: 'The walkthrough on its own page', icon: 'external', command: 'tour-newtab' },
        ],
      },
      { caption: 'Present', tools: [{ label: 'Video & marketing', title: 'Words, pictures and a film for buyers', icon: 'film', to: 'marketing' }] },
    ],
  },
  {
    // Its page is the files themselves, so it needs no tools of its own.
    key: 'output',
    label: 'Export',
    steps: ['exports'],
    groups: [],
  },
];

/** The ribbon tab a step belongs to. */
export const ribbonOf = (step: string) => RIBBON.find((t) => t.steps.includes(step)) ?? RIBBON[0]!;

/** The step a tab opens on: its first that this project has. */
const firstStep = (t: RibbonTab, has: ProjectKinds | null) => {
  const tools = t.groups.filter((g) => !g.on).flatMap((g) => g.tools).filter((x) => x.to);
  return tools.some((x) => x.to === t.steps[0] && !fits(x.needs, has)) ? (tools.find((x) => fits(x.needs, has))?.to ?? t.steps[0]!) : t.steps[0]!;
};

/** F-259: a tab whose pages all need something the project lacks is not shown, such as Model for a bare map. */
const opens = (t: RibbonTab, has: ProjectKinds | null) => {
  const tools = t.groups.flatMap((g) => g.tools).filter((x) => x.to);
  return tools.length === 0 || tools.some((x) => fits(x.needs, has));
};

export function Ribbon({ step, open, has }: { step: string; open: (step: string) => void; has: ProjectKinds | null }) {
  const active = ribbonOf(step);
  // Only what this project has: no wiring for a bare area, no utilities for one building.
  const tabs = RIBBON.filter((t) => t === active || (fits(t.needs, has) && opens(t, has)));
  return (
    <div className="ribbon">
      <div className="ribbon-tabs" role="tablist" aria-label="Disciplines">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.steps.includes(step)} className="ribbon-tab" onClick={() => !t.steps.includes(step) && open(firstStep(t, has))}>
            {t.label}
          </button>
        ))}
      </div>
      {active.groups.length > 0 && (
      <div className="ribbon-commands" role="toolbar" aria-label={`${active.label} tools`}>
        {active.groups
          .filter((g) => !g.on || g.on.includes(step))
          .map((g) => ({ ...g, tools: g.tools.filter((t) => fits(t.needs, has) || t.to === step) }))
          .filter((g) => g.tools.length > 0)
          .map((g) => (
          <div key={g.caption + g.tools.map((t) => t.label).join()} className="ribbon-group">
            <div className="ribbon-group-tools">
              {g.tools.map((tool) => (
                <button
                  key={tool.label + (tool.to ?? tool.command)}
                  className="ribbon-tool"
                  title={tool.title}
                  aria-pressed={tool.to ? tool.to === step || (tool.to === 'mechanical' && step === 'services-3d') : undefined}
                  onClick={() => (tool.to ? open(tool.to) : sendRibbonCommand(tool.command!))}
                >
                  {ICONS[tool.icon]}
                  <span>{tool.label}</span>
                </button>
              ))}
            </div>
            <span className="ribbon-caption">{g.caption}</span>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}

const svg = (body: ReactNode) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {body}
  </svg>
);
const ICONS = {
  brief: svg(<><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4M10 12h5M10 16h5" /></>),
  plan: svg(<><rect x="3.5" y="3.5" width="17" height="17" /><path d="M3.5 12h9v8.5M12.5 3.5v5M16 12h4.5" /></>),
  design: svg(<><path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2s-1-1.5-1-2.5 1-1.5 2.5-1.5H18a3 3 0 0 0 3-3c0-4.5-4-9-9-9z" /><circle cx="7.5" cy="11" r="1" /><circle cx="10.5" cy="7" r="1" /><circle cx="15" cy="7.5" r="1" /></>),
  code: svg(<><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></>),
  cube: svg(<><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></>),
  shuffle: svg(<><path d="M4 7h4l8 10h4M4 17h4l2-2.5M14 9.5L16 7h4M18 4l3 3-3 3M18 14l3 3-3 3" /></>),
  pipes: svg(<><path d="M4 3v7a4 4 0 0 0 4 4h12M9 3v5a1 1 0 0 0 1 1h10" /><path d="M2.500 6h8M17 7v9M4 20l4-3v3l4-3" /></>),
  bolt: svg(<path d="M13 2L5 14h6l-1 8 8-12h-6z" />),
  drop: svg(<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />),
  wind: svg(<><path d="M3 9h12a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h8" /></>),
  map: svg(<><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z" /><path d="M9 4v14M15 6v14" /></>),
  walk: svg(<><circle cx="13" cy="4.5" r="1.5" /><path d="M10 21l2-6 3 3v3M9 11l3-3 3 3 3 1M12 8l-1 5" /></>),
  pano: svg(<><ellipse cx="12" cy="12" rx="9" ry="4" /><path d="M3 12v3c0 2.2 4 4 9 4s9-1.8 9-4v-3" /><path d="M12 8v4" /></>),
  film: svg(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" /></>),
  download: svg(<><path d="M12 3v12M8 11l4 4 4-4" /><path d="M5 19h14" /></>),
  route: svg(<><circle cx="6" cy="18" r="2" /><circle cx="18" cy="6" r="2" /><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6" /></>),
  expand: svg(<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />),
  share: svg(<><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.3 10.8l7.4-3.6M8.3 13.2l7.4 3.6" /></>),
  coin: svg(<><circle cx="12" cy="12" r="8.5" /><path d="M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.4 0-2.5.7-2.5 1.8 0 2.6 5 1.2 5 3.8 0 1.1-1.1 1.9-2.5 1.9-1.2 0-2.2-.5-2.7-1.4M12 6.5V8m0 8v1.5" /></>),
  check: svg(<><path d="M5 4h14v16H5z" /><path d="M8.5 9.5l1.7 1.7 3.3-3.4M8.5 15.5h7" /></>),
  frame: svg(<><path d="M4 20V4M20 20V4M4 8h16M4 14h16M12 4v16" /></>),
  flame: svg(<path d="M12 3s5 4.5 5 9.5a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5.5 1-8z" />),
  bulb: svg(<><path d="M9 17h6M10 20h4M12 3a6 6 0 0 0-3.5 10.900c.6.5 1 1.2 1 2.100h5c0-.9.4-1.6 1-2.100A6 6 0 0 0 12 3z" /></>),
  sun: svg(<><circle cx="12" cy="12" r="4" /><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.5 12H21M5.6 5.600l1.8 1.800M16.6 16.600l1.8 1.800M5.6 18.400l1.8-1.800M16.6 7.400l1.8-1.8" /></>),
  camera: svg(<><path d="M3 8h13v9H3zM16 11l5-3v9l-5-3" /></>),
  external: svg(<><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v6H4V6h6" /></>),
  // Two pipes crossing, with the spot where they meet ringed.
};
