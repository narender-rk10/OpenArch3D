/**
 * F-209: what a project can be made of. The person chooses this at the start; it is never guessed from
 * their words. A project holds several parts of different types (a township of ten towers, a school,
 * a power network). Each type says what it builds, which steps of the project it shows, and whether it
 * works today (`ready`) or is on the list but not built yet (`planned`). A planned type is still chosen
 * and kept, and its page says plainly what it will do, so nothing on the screen is empty or hidden.
 */
/** One part of a project. The page and the server both read this file, so it imports nothing. */
interface ProjectPart {
  type: string;
  name?: string;
  count: number;
}

export type Scope = 'room' | 'flat' | 'house' | 'building' | 'township' | 'city';
/** F-211: the engineering steps of a project, each a report worked out from the plan. */
export const ENGINEERING_KINDS = ['cost', 'codes', 'structure', 'fire', 'lighting', 'solar', 'lowvoltage'] as const;
export type EngineeringKind = (typeof ENGINEERING_KINDS)[number];
export const isEngineeringKind = (step: string): step is EngineeringKind => (ENGINEERING_KINDS as readonly string[]).includes(step);

export type Extra = 'electrical' | 'plumbing' | 'utilities';

export interface Category {
  id: string;
  label: string;
  blurb: string;
}

export interface ProjectType {
  id: string;
  category: string;
  label: string;
  hint: string;
  status: 'ready' | 'planned';
  /** The size of design the builder is asked for. Only ready types that make a place have one. */
  scope?: Scope;
  /** Words added to the brief so the design knows what kind of place this is. */
  words?: string;
  /** A wiring or plumbing design made with the build. */
  extra?: Extra;
  /** What it shows in the ribbon, so a flat has no utilities map and a township has no wall editor. */
  shows: { building?: boolean; area?: boolean };
  /** The step of the project it opens on. */
  opens: string;
  /** For a planned type: what it will do, and what comes first. */
  will?: string[];
}

export const CATEGORIES: Category[] = [
  { id: 'interiors', label: 'Interiors', blurb: 'One room or one home inside, designed in full.' },
  { id: 'buildings', label: 'Buildings', blurb: 'A whole building: floors, rooms, structure and its look.' },
  { id: 'sites', label: 'Sites & masterplans', blurb: 'Land, plots, streets, parks, a township or a city.' },
  { id: 'services', label: 'Services & engineering', blurb: 'Wiring, pipes, air, fire and power, on their own or inside a building.' },
  { id: 'study', label: 'Structure, cost & approvals', blurb: 'The numbers and the paperwork behind a design.' },
  { id: 'media', label: 'Presentation', blurb: 'Pictures, films and sheets to sell or explain a design.' },
];

const B = { building: true };
const A = { area: true };

export const TYPES: ProjectType[] = [
  // Interiors
  { id: 'room', category: 'interiors', label: 'Room', hint: 'One room, designed in full.', status: 'ready', scope: 'room', shows: B, opens: 'design' },
  { id: 'flat', category: 'interiors', label: 'Flat / apartment', hint: 'An apartment and its interiors.', status: 'ready', scope: 'flat', shows: B, opens: 'design' },
  { id: 'hotel-room', category: 'interiors', label: 'Hotel room', hint: 'A guest room with its bathroom, from your photos or words.', status: 'ready', scope: 'room', words: 'A hotel guest room with an attached bathroom.', shows: B, opens: 'design' },
  { id: 'office-fitout', category: 'interiors', label: 'Office fit-out', hint: 'Desks, meeting rooms and a pantry inside a floor.', status: 'ready', scope: 'flat', words: 'An office fit-out: open desks, meeting rooms, a pantry and a reception.', shows: B, opens: 'design' },
  { id: 'shop', category: 'interiors', label: 'Shop / showroom', hint: 'A retail floor, displays and a counter.', status: 'planned', shows: B, opens: 'brief', will: ['A shop floor laid out round the customer’s path', 'Shelves, displays, a counter and a stock room', 'Shop lighting and signage in the walkthrough'] },
  { id: 'kitchen-bath', category: 'interiors', label: 'Kitchen & bathroom', hint: 'Cabinet runs, fixtures and finishes for wet rooms.', status: 'planned', shows: B, opens: 'brief', will: ['Cabinet runs with a cut list', 'Fixtures placed to clearances', 'Tile and counter finishes, priced'] },
  // Buildings
  { id: 'house', category: 'buildings', label: 'House / villa', hint: 'A home, its garden and approach.', status: 'ready', scope: 'house', shows: B, opens: 'design' },
  { id: 'apartment-block', category: 'buildings', label: 'Apartment block / tower', hint: 'Several floors of flats round a core.', status: 'ready', scope: 'building', words: 'A residential apartment building with flats round a lift and stair core.', shows: B, opens: 'design' },
  { id: 'office-building', category: 'buildings', label: 'Office building', hint: 'Floors of offices, a lobby and parking.', status: 'ready', scope: 'building', words: 'An office building with a lobby, office floors and parking.', shows: B, opens: 'design' },
  { id: 'hotel', category: 'buildings', label: 'Hotel', hint: 'Guest floors, a lobby, dining and back of house.', status: 'ready', scope: 'building', words: 'A hotel with guest room floors, a lobby, a restaurant and back-of-house rooms.', shows: B, opens: 'design' },
  { id: 'school', category: 'buildings', label: 'School / college', hint: 'Classrooms, labs, a hall and a playground.', status: 'ready', scope: 'building', words: 'A school with classrooms, laboratories, a library, an assembly hall and a playground.', shows: B, opens: 'design' },
  { id: 'hospital', category: 'buildings', label: 'Hospital / clinic', hint: 'Wards, theatres, clinics and their circulation.', status: 'planned', shows: B, opens: 'brief', will: ['Wards, theatres and clinics placed by clinical adjacency', 'Clean and dirty routes kept apart', 'Medical gas and backup power in the services'] },
  { id: 'industrial', category: 'buildings', label: 'Warehouse / factory', hint: 'Big spans, loading bays and a process line.', status: 'planned', shows: B, opens: 'brief', will: ['Long-span structure and column grid', 'Loading bays, racking and a process flow', 'Crane and fire-load checks'] },
  // Sites & masterplans
  { id: 'plot', category: 'sites', label: 'Plot & landscape', hint: 'One plot: garden, paving, trees and water.', status: 'planned', shows: A, opens: 'brief', will: ['Garden beds, lawns, paving and trees placed on the plot', 'Levels, drainage and a planting list', 'Seen in the walkthrough with the house'] },
  { id: 'township', category: 'sites', label: 'Township / campus', hint: 'Buildings, roads, trains, parks and rides, from words and photos.', status: 'ready', scope: 'township', shows: { area: true, building: true }, opens: 'design' },
  { id: 'district', category: 'sites', label: 'District / neighbourhood', hint: 'A few blocks with a market street and a park.', status: 'ready', scope: 'township', words: 'A city district of mixed blocks with a main street, a market and a park.', shows: { area: true, building: true }, opens: 'design' },
  { id: 'city', category: 'sites', label: 'City', hint: 'Districts, roads and rail lines.', status: 'ready', scope: 'city', shows: { area: true, building: true }, opens: 'design' },
  { id: 'roads', category: 'sites', label: 'Roads & transport', hint: 'Streets, junctions, a metro or a station.', status: 'planned', shows: A, opens: 'brief', will: ['Street hierarchy, junctions and parking', 'Bus, metro and station areas', 'Traffic flow shown in the walkthrough'] },
  // Services
  { id: 'electrical', category: 'services', label: 'Electrical wiring', hint: 'Switches, sockets, lights, circuits and the board.', status: 'ready', extra: 'electrical', shows: B, opens: 'electrical' },
  { id: 'plumbing', category: 'services', label: 'Plumbing', hint: 'Fixtures, hot and cold water, drains and the tank.', status: 'ready', extra: 'plumbing', shows: B, opens: 'plumbing' },
  { id: 'hvac', category: 'services', label: 'Air conditioning & ventilation', hint: 'AC, ducts, fresh air and gas.', status: 'ready', shows: B, opens: 'mechanical' },
  { id: 'networks', category: 'services', label: 'Utility networks', hint: 'Water, sewer, power and cables under the roads.', status: 'ready', extra: 'utilities', shows: A, opens: 'utilities' },
  { id: 'fire', category: 'services', label: 'Fire safety', hint: 'Escape routes, detectors, sprinklers and extinguishers, placed on the plan.', status: 'ready', shows: B, opens: 'fire' },
  { id: 'lighting', category: 'services', label: 'Lighting design', hint: 'Light levels, luminaires and their yearly energy.', status: 'ready', shows: B, opens: 'lighting' },
  { id: 'solar', category: 'services', label: 'Solar & energy', hint: 'Roof panels, batteries and yearly yield.', status: 'ready', shows: B, opens: 'solar' },
  { id: 'low-voltage', category: 'services', label: 'Data, CCTV & security', hint: 'Network points, cameras, access and alarms.', status: 'ready', shows: B, opens: 'lowvoltage' },
  // Study
  { id: 'structure', category: 'study', label: 'Structure', hint: 'Columns, beams, slabs and foundations.', status: 'ready', shows: B, opens: 'structure' },
  { id: 'cost', category: 'study', label: 'Cost & quantities', hint: 'A priced bill of quantities, from rates you can change.', status: 'ready', shows: B, opens: 'cost' },
  { id: 'approvals', category: 'study', label: 'Approvals & codes', hint: 'The plan checked, rule by rule, against typical building rules.', status: 'ready', shows: B, opens: 'codes' },
  // Media
  { id: 'marketing', category: 'media', label: 'Marketing & video', hint: 'Words, pictures, a film and an infographic for buyers.', status: 'ready', shows: {}, opens: 'marketing' },
];

export const typeOf = (id: string) => TYPES.find((t) => t.id === id);
export const categoryOf = (id: string) => CATEGORIES.find((c) => c.id === id);
export const typesIn = (category: string) => TYPES.filter((t) => t.category === category);

const SIZE: Scope[] = ['room', 'flat', 'house', 'building', 'township', 'city'];

/** The largest place the parts make, which is the size the builder is asked for. */
export function primaryScope(parts: ProjectPart[]): Scope | undefined {
  let best = -1;
  for (const part of parts) {
    const scope = typeOf(part.type)?.scope;
    if (scope) best = Math.max(best, SIZE.indexOf(scope));
  }
  return best < 0 ? undefined : SIZE[best];
}

export const readyParts = (parts: ProjectPart[]) => parts.filter((p) => typeOf(p.type)?.status === 'ready');


/** Words that tell the design what the project holds, in the person's own terms. */
export function partsWords(parts: ProjectPart[], title?: string): string {
  const lines = readyParts(parts)
    .map((p) => {
      const type = typeOf(p.type)!;
      if (!type.words && !type.scope) return '';
      const what = type.words ?? type.label;
      const count = p.count > 1 ? `${p.count} × ` : '';
      return `${count}${p.name ? `${p.name}: ` : ''}${what}`.trim();
    })
    .filter(Boolean);
  if (lines.length < 2 && !parts.some((p) => p.count > 1 || p.name)) return lines.length === 1 && typeOf(parts[0]!.type)?.words ? lines[0]! : '';
  return `${title ? `${title} holds: ` : 'This project holds: '}${lines.join('; ')}.`;
}

/** What a set of parts shows in the ribbon. With no parts chosen yet, everything shows. */
export function shownKinds(parts: ProjectPart[]): { building: boolean; area: boolean } | null {
  const ready = readyParts(parts).map((p) => typeOf(p.type)!);
  if (ready.length === 0) return null;
  return { building: ready.some((t) => t.shows.building), area: ready.some((t) => t.shows.area) };
}

/** The first step to open on: the first ready part's own. */
export const firstStep = (parts: ProjectPart[]) => readyParts(parts).map((p) => typeOf(p.type)!).find((t) => t.scope)?.opens ?? readyParts(parts).map((p) => typeOf(p.type)!)[0]?.opens ?? 'map';
