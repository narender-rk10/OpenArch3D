/**
 * F-259: one project holds many things. A building is added beside what a project already has: its map, its
 * other buildings and their furniture all stay. Before this, a building asked for in a project that was a map
 * made a new plan, and the map was lost from the project.
 */
import { findSpot, PLOT_MARGIN, settle, ZONE_OF } from '@openarch3d/integrator';
import { applyDesign } from '@openarch3d/orchestrator';
import { buildingBounds, insidePolygon, projectOf, SpecError, validateSpec, type Building, type Parcel, type Point, type ProjectSpec } from '@openarch3d/spec';
import { solveOnRoomierSite } from './orchestrate.js';
import { ProjectSpecStore, type StoredProject, type VersionInfo } from './store.js';
import { parseBrief, type ToolContext } from './tools.js';

/** Holds the new building while it is laid out, so a failed one leaves nothing behind. */
class ScratchStore extends ProjectSpecStore {
  private readonly held = new Map<string, StoredProject>();
  async getProject(_org: string, specId: string) {
    return this.held.get(specId);
  }
  async putProject(_org: string, project: StoredProject) {
    this.held.set(project.spec.specId, project);
  }
  async versions(): Promise<VersionInfo[]> {
    return [];
  }
  async readVersion() {
    return undefined;
  }
  async nameVersion() {
    return false;
  }
}

export interface AddBuildingInput {
  specId: string;
  brief: string;
  name?: string | undefined;
  use?: Building['use'] | undefined;
  plotId?: string | undefined;
  near?: { x: number; y: number } | undefined;
  replace?: boolean | undefined;
}

const cents = (n: number) => Math.round(n * 100) / 100 || 0;
/** Clear ground between buildings that stand together with no map round them. */
const APART = 6;

/** Where a building stands in the frame its designed rooms were placed in. */
const originOf = (project: ProjectSpec): Point => (project.district ? (project.buildings[0]?.origin ?? [0, 0]) : [0, 0]);

/**
 * The rooms and garden designed by the AI go with their building when it moves, as when a flat designed
 * first is put on a map later. They belong to the project's first building. @deterministic
 */
export function carryDesign(before: ProjectSpec | undefined, after: ProjectSpec): ProjectSpec {
  if (!before?.design || !after.design) return after;
  const [from, to] = [originOf(before), originOf(after)];
  const by: Point = [to[0] - from[0], to[1] - from[1]];
  if (Math.hypot(by[0], by[1]) < 1e-6) return after;
  const parts = after.design.parts.map((p) => (p.place && ((p.kind === 'room' && !p.value?.['buildingId']) || p.partId === 'site-plot') ? { ...p, place: { ...p.place, at: [cents(p.place.at[0] + by[0]), cents(p.place.at[1] + by[1])] as Point } } : p));
  // Only the joined scene is made again: the finishes and paint may have been changed by hand since.
  const { design } = applyDesign({ ...after, design: { ...after.design, parts } });
  return { ...after, ...(design ? { design } : {}) };
}

/** The new building's place: the plot asked for, the spot asked for, or clear ground found for it. */
function place(project: ProjectSpec, building: Building, input: AddBuildingInput): { project: ProjectSpec; plot?: string; replaced: number } {
  const bounds = buildingBounds(building)!;
  const [w, d] = [bounds[2] - bounds[0], bounds[3] - bounds[1]];
  const middle: Point = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const standAt = (at: Point): Building => ({ ...building, origin: [cents(at[0] - middle[0]), cents(at[1] - middle[1])] });
  const area = project.district;

  if (!area) {
    // No map yet: it stands beside the others, clear of them.
    const edge = Math.max(0, ...project.buildings.map((b) => (buildingBounds(b)?.[2] ?? 0) + b.origin[0]));
    const placed: Building = project.buildings.length ? { ...building, origin: [cents(edge + APART - bounds[0]), 0] } : building;
    const width = Math.max(project.site.width, Math.ceil(bounds[2] + placed.origin[0] + APART));
    return { project: { ...project, site: { ...project.site, width, depth: Math.max(project.site.depth, Math.ceil(bounds[3] + APART)) }, buildings: [...project.buildings, placed] }, replaced: 0 };
  }

  if (input.plotId) {
    const plot = area.parcels.find((p) => p.parcelId === input.plotId);
    if (!plot) throw new SpecError('SPEC_INVALID', `There is no plot "${input.plotId}".`, { hint: `Plots: ${area.parcels.slice(0, 40).map((p) => p.parcelId).join(', ') || 'none; leave plotId out to have one made'}.` });
    if (plot.buildingId) throw new SpecError('SPEC_INVALID', `Plot "${plot.parcelId}" already has a designed building.`, { hint: 'Choose another plot, or leave plotId out.' });
    const xs = plot.polygon.map((p) => p[0]);
    const ys = plot.polygon.map((p) => p[1]);
    const at: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const corners: Point[] = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, y]) => [at[0] + x!, at[1] + y!]);
    if (!corners.every((c) => insidePolygon(c, plot.polygon))) {
      throw new SpecError('SPEC_INVALID', `The building came out ${w.toFixed(0)} by ${d.toFixed(0)} m, which does not fit plot "${plot.parcelId}".`, { hint: 'Ask for a smaller building or more floors, or choose a bigger plot.' });
    }
    const rest: Parcel = { ...plot, buildingId: building.buildingId };
    delete rest.massing;
    return { project: { ...project, buildings: [...project.buildings, standAt(at)], district: { ...area, parcels: area.parcels.map((p) => (p === plot ? rest : p)) } }, plot: plot.parcelId, replaced: 0 };
  }

  if (input.near) {
    const near: Point = [input.near.x, input.near.y];
    const standing = area.context?.buildings ?? [];
    const kept = input.replace ? standing.filter((b) => !insidePolygon(near, b.outline)) : standing;
    const cleared = area.context ? { ...area, context: { ...area.context, buildings: kept } } : area;
    const spot = findSpot(cleared, w + PLOT_MARGIN * 2, d + PLOT_MARGIN * 2, near);
    if (!spot) throw new SpecError('SPEC_INVALID', `There is no clear ground of ${w.toFixed(0)} by ${d.toFixed(0)} m near there.`, { hint: 'Choose another spot, or ask for a smaller building.' });
    const taken = new Set(area.parcels.map((p) => p.parcelId));
    let parcelId = `plot-${building.buildingId}`;
    for (let n = 2; taken.has(parcelId); n++) parcelId = `plot-${building.buildingId}-${n}`;
    const gone = new Set(spot.replaces);
    const district = { ...cleared, parcels: [...area.parcels, { parcelId, name: `${building.name} plot`, polygon: spot.polygon, zone: ZONE_OF[building.use], buildingId: building.buildingId }] };
    if (district.context) district.context = { ...district.context, buildings: kept.filter((_, i) => !gone.has(i)) };
    return { project: { ...project, buildings: [...project.buildings, standAt(spot.at)], district }, plot: parcelId, replaced: standing.length - kept.length + gone.size };
  }

  const settled = settle({ ...project, buildings: [...project.buildings, building] });
  const missed = settled.unplaced.find((u) => u.buildingId === building.buildingId);
  if (missed) throw new SpecError('SPEC_INVALID', `It could not be placed: ${missed.reason}.`, { hint: 'Ask for a smaller building, or a bigger map.' });
  const put = settled.placed.find((p) => p.buildingId === building.buildingId);
  return { project: settled.project, ...(put ? { plot: put.parcelId } : {}), replaced: put?.replaced ?? 0 };
}

/** F-259: lay a building out from words and add it to a project, keeping everything already there. */
export async function addBuilding(input: AddBuildingInput, ctx: ToolContext) {
  if (!(await ctx.specs.getProject(ctx.orgId, input.specId))) throw new SpecError('SPEC_INVALID', `No project "${input.specId}".`, { hint: 'Use parse_brief to start one.' });
  const scratch: ToolContext = { ...ctx, specs: new ScratchStore() };
  const parsed = await parseBrief({ brief: input.brief }, scratch);
  const solved = await solveOnRoomierSite(scratch, parsed.spec, parsed.assumptions);
  // Read again: laying it out can take a minute, and the project may have changed meanwhile.
  const stored = (await ctx.specs.getProject(ctx.orgId, input.specId))!;
  const { spec } = stored;
  const made = projectOf(solved.spec).buildings[0]!;
  const name = (input.name?.trim() || (spec.buildings.length ? `${made.name} ${spec.buildings.length + 1}` : made.name)).slice(0, 80);
  const taken = new Set(spec.buildings.map((b) => b.buildingId));
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'building';
  let buildingId = base;
  for (let n = 2; taken.has(buildingId); n++) buildingId = `${base}-${n}`;
  const placed = place(spec, { ...made, buildingId, name, ...(input.use ? { use: input.use } : {}), origin: [0, 0] }, input);
  const assumptions = solved.spec.metadata.assumptions;
  const checked = validateSpec({ ...placed.project, constraints: { ...solved.spec.constraints, ...spec.constraints } });
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}`, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  await ctx.specs.putProject(ctx.orgId, { spec: checked.spec, furniture: stored.furniture }, `Added ${name}`);
  return {
    specId: spec.specId,
    buildingId,
    name,
    floors: made.levels.length,
    rooms: made.program.rooms.map((r) => r.label),
    ...(placed.plot ? { plot: placed.plot } : {}),
    ...(placed.replaced ? { replaced: placed.replaced } : {}),
    assumptions,
    unresolved: parsed.unresolved,
  };
}
