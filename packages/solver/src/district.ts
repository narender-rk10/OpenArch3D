import { checkDistrict, type District, type Parcel, type Point, type ProjectSpec, type Rail, type Road, type Zone } from '@openarch3d/spec';

/** What a brief asks of a district, before any geometry: as a model reads it, or a user writes it. */
export interface DistrictProgram {
  name: string;
  /** Total land, when the brief says. */
  areaHectares?: number;
  uses: { zone: Zone; name: string; count: number; floors?: number; coverage?: number }[];
  metro?: 'elevated' | 'underground' | 'ground' | 'none';
  railway?: boolean;
  maxFsi?: number;
}

export interface SolvedDistrict {
  district: District;
  assumptions: string[];
}

/** F-261: the ground one building of each use covers, in square metres, for a district the brief gave no area for. */
const BUILDING_AREA: Record<Exclude<Zone, 'park'>, number> = { residential: 750, commercial: 1100, office: 1000, mixed: 900, school: 1200, civic: 700, industrial: 2500, parking: 1800 };
/** A house of up to three floors, not a tower. */
const HOUSE_AREA = 220;
const HOUSE_FLOORS = 3;
const PARK_AREA = 5000;
/** The share of a plot left inside its setback, for sizing before the grid is known. */
const INSIDE_SETBACK = 0.65;
const SMALLEST_PLOT = 1200;
const SMALLEST_LAND = 9000;
const buildingArea = (item: { zone: Zone; floors?: number }) => (item.zone === 'park' ? 0 : item.zone === 'residential' && item.floors !== undefined && item.floors <= HOUSE_FLOORS ? HOUSE_AREA : BUILDING_AREA[item.zone]);
const plotArea = (item: { zone: Zone; floors?: number }) => (item.zone === 'park' ? PARK_AREA : Math.max(SMALLEST_PLOT, buildingArea(item) / MASSING[item.zone].coverage / INSIDE_SETBACK));
/** Storeys and plot coverage when the brief gives none. */
const MASSING: Record<Exclude<Zone, 'park'>, { floors: number; coverage: number }> = {
  residential: { floors: 14, coverage: 0.3 },
  commercial: { floors: 4, coverage: 0.55 },
  office: { floors: 10, coverage: 0.35 },
  mixed: { floors: 8, coverage: 0.4 },
  school: { floors: 3, coverage: 0.35 },
  civic: { floors: 3, coverage: 0.4 },
  industrial: { floors: 2, coverage: 0.5 },
  parking: { floors: 4, coverage: 0.8 },
};
/** Roads take about this share of a district. */
const ROAD_SHARE = 0.22;
const AVENUE = { width: 30, lanes: 6 };
const STREET = { width: 18, lanes: 2 };
/** F-261: a small township's main road and lanes. A metro still needs the wide avenue over it. */
const SMALL_AVENUE = { width: 18, lanes: 2 };
const SMALL_STREET = { width: 12, lanes: 2 };
/** Up to this many plots is a small township. */
const SMALL = 16;
/** A railway along the north edge keeps this strip: its corridor, and a little more. */
const RAIL_STRIP = 12;
/** One storey, for FSI. Matches the massing default in the compilers. */
const MAX_FLOORS = 60;

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'parcel';
const round = (n: number) => Math.round(n * 100) / 100;
const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  [round(x0), round(y0)],
  [round(x1), round(y0)],
  [round(x1), round(y1)],
  [round(x0), round(y1)],
];

/** Where each kind of use would rather be: smaller is better. */
function preference(zone: Zone, cell: { col: number; row: number; onAvenue: boolean }, cols: number, rows: number): number {
  const fromCentre = Math.hypot(cell.col - (cols - 1) / 2, cell.row - (rows - 1) / 2);
  switch (zone) {
    case 'park':
      return fromCentre;
    case 'commercial':
    case 'office':
    case 'mixed':
    case 'civic':
      return (cell.onAvenue ? 0 : 10) + fromCentre * 0.1;
    case 'school':
      return (cell.onAvenue ? 4 : 0) + fromCentre * 0.5;
    case 'industrial':
    case 'parking':
      return -fromCentre;
    default:
      return (cell.onAvenue ? 2 : 0) - fromCentre * 0.2;
  }
}

/** The order uses choose their plots in: the most particular first. */
const CHOOSING: Zone[] = ['park', 'commercial', 'office', 'mixed', 'civic', 'school', 'industrial', 'parking', 'residential'];

/**
 * F-155: lay out a district from its program: a grid of blocks with an avenue through the middle,
 * streets between, a metro along the avenue, a railway along the north edge, and one plot a use.
 * The answer always passes `checkDistrict`.
 * @deterministic
 */
export function solveDistrict(program: DistrictProgram): SolvedDistrict {
  const assumptions: string[] = [];
  const items = program.uses.flatMap((use) =>
    Array.from({ length: Math.max(1, Math.min(20, Math.round(use.count))) }, (_, i) => ({ ...use, label: use.count > 1 ? `${use.name} ${i + 1}` : use.name })),
  );
  if (items.length === 0) throw new Error('A district needs at least one use.');
  const demand = items.reduce((sum, item) => sum + plotArea(item), 0);
  /** Sized to what is built, not to land the brief names. */
  const compact = !program.areaHectares;
  const small = compact && items.length <= SMALL && (program.metro ?? 'none') === 'none';
  const avenueSize = small ? SMALL_AVENUE : AVENUE;
  const streetSize = small ? SMALL_STREET : STREET;
  let area = (program.areaHectares ?? 0) * 10000;
  if (!area) {
    // One or two plots still need the main road, and the two rows either side of it.
    area = Math.max(SMALLEST_LAND, Math.round(demand / (1 - ROAD_SHARE) / 1000) * 1000);
    assumptions.push(`assumed ${(area / 10000).toFixed(1)} ha of land, from the size of its buildings, because the brief gave no area`);
  }
  // A grid of blocks as near square as the land allows, with a block for every use.
  const width = Math.round(Math.sqrt((area * 4) / 3));
  const depth = Math.round(area / width);
  const n = items.length;
  const railway = program.railway ?? false;
  const top = railway ? depth - RAIL_STRIP : depth;
  // The grid with the fewest spare blocks, whose blocks are nearest square. Two rows at least,
  // so an avenue can run between them.
  let cols = 1;
  let rows = 2;
  let best = Infinity;
  for (let r = 2; r <= Math.max(2, n); r++) {
    const c = Math.max(1, Math.ceil(n / r));
    const bw = (width - (c - 1) * streetSize.width) / c;
    const bh = (top - avenueSize.width - (r - 2) * streetSize.width) / r;
    if (bw <= 0 || bh <= 0) continue;
    const score = (c * r - n) * 1.5 + Math.abs(Math.log(bw / bh));
    if (score < best - 1e-9) {
      best = score;
      cols = c;
      rows = r;
    }
  }
  // The avenue runs east-west between the middle rows; the other rows are split by streets.
  const avenueAfter = rows >= 2 ? Math.floor(rows / 2) - 1 : -1;
  const gaps = Array.from({ length: rows - 1 }, (_, i) => (i === avenueAfter ? avenueSize.width : streetSize.width));
  const blockW = (width - (cols - 1) * streetSize.width) / cols;
  const blockH = (top - gaps.reduce((s, g) => s + g, 0)) / rows;
  if (blockW < 30 || blockH < 30) {
    throw new Error(`${(area / 10000).toFixed(1)} ha is too small for ${n} plots with roads between them.`);
  }

  const roads: Road[] = [];
  const rowY: number[] = [];
  let y = 0;
  for (let r = 0; r < rows; r++) {
    rowY.push(y);
    y += blockH;
    if (r < rows - 1) {
      const gap = gaps[r]!;
      const centre = round(y + gap / 2);
      const avenue = r === avenueAfter;
      roads.push({
        roadId: avenue ? 'avenue' : `street-${r + 1}`,
        name: avenue ? 'Central Avenue' : `Cross Street ${r + 1}`,
        kind: avenue ? 'avenue' : 'street',
        centerline: [[0, centre], [width, centre]],
        width: gap,
        lanes: avenue ? avenueSize.lanes : streetSize.lanes,
      });
      y += gap;
    }
  }
  const colX: number[] = [];
  for (let c = 0; c < cols; c++) {
    colX.push(c * (blockW + streetSize.width));
    if (c < cols - 1) {
      const centre = round(colX[c]! + blockW + streetSize.width / 2);
      const name = cols === 2 ? 'Main Street' : cols === 3 ? ['West Street', 'East Street'][c]! : `Street ${c + 1}`;
      roads.push({ roadId: `street-${String.fromCharCode(97 + c)}`, name, kind: 'street', centerline: [[centre, 0], [centre, round(top)]], width: streetSize.width, lanes: streetSize.lanes });
    }
  }

  // Blocks, and who gets which.
  const avenue = roads.find((r) => r.roadId === 'avenue');
  const cells = Array.from({ length: rows * cols }, (_, k) => {
    const row = Math.floor(k / cols);
    const col = k % cols;
    return { row, col, onAvenue: avenue !== undefined && (row === avenueAfter || row === avenueAfter + 1), taken: false };
  });
  const parcels: Parcel[] = [];
  const ids = new Set<string>();
  const ordered = [...items].sort((a, b) => CHOOSING.indexOf(a.zone) - CHOOSING.indexOf(b.zone));
  for (const item of ordered) {
    const free = cells.filter((cell) => !cell.taken);
    const cell = free.reduce((best, next) => (preference(item.zone, next, cols, rows) < preference(item.zone, best, cols, rows) - 1e-9 ? next : best));
    cell.taken = true;
    let id = slug(item.label);
    for (let k = 2; ids.has(id); k++) id = `${slug(item.label)}-${k}`;
    ids.add(id);
    const x0 = colX[cell.col]!;
    const y0 = rowY[cell.row]!;
    const polygon = rect(x0, y0, x0 + blockW, y0 + blockH);
    if (item.zone === 'park') {
      parcels.push({ parcelId: id, name: item.label, polygon, zone: 'park' });
      continue;
    }
    const defaults = MASSING[item.zone];
    let floors = Math.max(1, Math.min(MAX_FLOORS, Math.round(item.floors ?? defaults.floors)));
    const setback = Math.max(4, Math.min(12, Math.round(floors * 0.4)));
    const buildable = Math.max(0, blockW - 2 * setback) * Math.max(0, blockH - 2 * setback);
    // One building on its plot, at the size such a building is: not a slab as wide as the block.
    const usual = compact && buildable > 0 ? buildingArea({ ...item, floors }) / buildable : floors >= 18 ? 0.2 : defaults.coverage;
    const coverage = Math.max(compact ? 0.05 : 0.1, Math.min(0.8, item.coverage ?? usual));
    if (program.maxFsi) {
      const fsi = (buildable * coverage * floors) / (blockW * blockH);
      if (fsi > program.maxFsi) {
        const fit = Math.max(1, Math.floor((program.maxFsi * blockW * blockH) / (buildable * coverage)));
        assumptions.push(`lowered ${item.label} from ${floors} to ${fit} floors to keep its FSI within ${program.maxFsi}`);
        floors = fit;
      }
    }
    parcels.push({ parcelId: id, name: item.label, polygon, zone: item.zone, setback, massing: { floors, coverage: round(coverage) } });
  }
  // Blocks no use asked for are left green.
  const spare = cells.filter((cell) => !cell.taken);
  for (const [k, cell] of spare.entries()) {
    const x0 = colX[cell.col]!;
    const y0 = rowY[cell.row]!;
    parcels.push({ parcelId: `green-${k + 1}`, name: spare.length > 1 ? `Green ${k + 1}` : 'Green', polygon: rect(x0, y0, x0 + blockW, y0 + blockH), zone: 'park' });
  }
  if (spare.length > 0) assumptions.push(`left ${spare.length} spare block${spare.length > 1 ? 's' : ''} as open green`);

  const rails: Rail[] = [];
  const metro = program.metro ?? 'none';
  if (metro !== 'none') {
    if (avenue) {
      rails.push({ railId: 'metro', name: 'Metro', kind: 'metro', centerline: avenue.centerline.map((p) => [p[0], p[1]] as Point), tracks: 2, level: metro === 'ground' ? 'elevated' : metro });
      if (metro === 'ground') assumptions.push('raised the metro onto a viaduct over the avenue, because a line on the ground would cut the district in two');
    } else assumptions.push('left out the metro: the district is one row of blocks, with no avenue to carry it');
  }
  if (railway) rails.push({ railId: 'railway', name: 'Railway', kind: 'rail', centerline: [[0, round(depth - RAIL_STRIP / 2 + 1)], [width, round(depth - RAIL_STRIP / 2 + 1)]], tracks: 2 });

  const district: District = { name: program.name, boundary: rect(0, 0, width, depth), roads, rails, parcels };
  // Made to pass; a failure here is a bug in the solver, not in the brief.
  const probe = { buildings: [], district } as unknown as ProjectSpec;
  const issues = checkDistrict(probe);
  if (issues.length > 0) throw new Error(`The district solver made an invalid layout: ${issues[0]!.message}`);
  return { district, assumptions };
}
