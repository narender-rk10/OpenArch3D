/**
 * IFC (BIM) export from the plan. The spec is the source of truth, so the model is built from the same
 * compiled layout the drawings use: storeys, walls with their real outline, doors and windows cut into
 * them, floor slabs under each storey's footprint and one space per room with its area. The file is
 * IFC4 (ISO 10303-21), readable by Revit, ArchiCAD, BlenderBIM and any IFC viewer. @deterministic
 */
import { storeyLayouts, type Layout2D } from '@openarch3d/compiler-2d';
import type { BuildingSpec, Opening, RoomType, Wall } from '@openarch3d/spec';
import { bool, cleanRing, DERIVED, enumValue, frameToLocal, IfcModel, identifier, int, label, signedArea, type IfcColor, type PlanFrame, type Vec2 } from './ifc-model.js';
import type { StepRef } from './step.js';

/** F-204: a run of pipe, cable or duct to write as segments, in plan metres with z up from the ground. */
export interface IfcServiceRun {
  levelId: string;
  kind: 'pipe' | 'cable' | 'duct';
  name: string;
  /** Outside diameter, metres. */
  diameter: number;
  color: string;
  path3: [number, number, number][];
}

export interface IfcExportOptions {
  /** The project's name, as IFC tools show it. */
  title?: string;
  /** F-204: the building's services, as pipe, cable and duct segments in their storeys. */
  services?: IfcServiceRun[];
  /** For the file header; fixed by default so the same plan always writes the same file. */
  timestamp?: string;
}

export interface IfcExport {
  /** The .ifc file, as text. */
  text: string;
  /** How many of each kind of element it holds. */
  counts: { storeys: number; walls: number; doors: number; windows: number; slabs: number; spaces: number; segments: number };
}

const SLAB_THICKNESS = 0.2;
const DEFAULT_SILL = 0.9;
const WALL_COLOR: IfcColor = { rgb: [0.9, 0.89, 0.86], opacity: 1 };
const SLAB_COLOR: IfcColor = { rgb: [0.7, 0.7, 0.68], opacity: 1 };
const GLASS_COLOR: IfcColor = { rgb: [0.6, 0.75, 0.85], opacity: 0.4 };
const DOOR_COLOR: IfcColor = { rgb: [0.55, 0.4, 0.28], opacity: 1 };
const SPACE_COLOR: IfcColor = { rgb: [0.8, 0.85, 0.95], opacity: 0.15 };

/** IFC's own names for what a room is used for. */
const SPACE_KIND: Partial<Record<RoomType, string>> = {
  bathroom: 'Bathroom',
  bedroom: 'Bedroom',
  kitchen: 'Kitchen',
  living: 'Living room',
  dining: 'Dining room',
  corridor: 'Corridor',
  stair: 'Stair',
  lift: 'Lift',
  parking: 'Parking',
};

function wallFrame(wall: Wall, z: number): PlanFrame & { length: number } {
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  return { origin: [wall.start[0], wall.start[1], z], angle: Math.atan2(dy, dx), length: Math.hypot(dx, dy) };
}

/** One building's plan as an IFC4 file. */
export function specToIfc(spec: BuildingSpec, layouts: readonly Layout2D[], options: IfcExportOptions = {}): IfcExport {
  const m = new IfcModel();
  const s = m.step;
  const counts = { storeys: 0, walls: 0, doors: 0, windows: 0, slabs: 0, spaces: 0, segments: 0 };
  const title = options.title ?? (spec.metadata.brief.slice(0, 80) || spec.specId);
  const seed = `${spec.specId}:${spec.building?.buildingId ?? 'main'}`;

  // Who made it, in what units, and the frames geometry is drawn in.
  const person = s.add('IFCPERSON', null, null, 'OpenArch3D', null, null, null, null, null);
  const org = s.add('IFCORGANIZATION', null, 'OpenArch3D', null, null, null);
  const owner = s.add('IFCPERSONANDORGANIZATION', person, org, null);
  const app = s.add('IFCAPPLICATION', org, '1', 'OpenArch3D', 'OpenArch3D');
  m.ownerHistory = s.add('IFCOWNERHISTORY', owner, app, null, enumValue('NOCHANGE'), null, null, null, int(0));
  const units = s.add('IFCUNITASSIGNMENT', [
    s.add('IFCSIUNIT', DERIVED, enumValue('LENGTHUNIT'), null, enumValue('METRE')),
    s.add('IFCSIUNIT', DERIVED, enumValue('AREAUNIT'), null, enumValue('SQUARE_METRE')),
    s.add('IFCSIUNIT', DERIVED, enumValue('VOLUMEUNIT'), null, enumValue('CUBIC_METRE')),
    s.add('IFCSIUNIT', DERIVED, enumValue('PLANEANGLEUNIT'), null, enumValue('RADIAN')),
  ]);
  // Plan north is +y; orientation turns true north from it.
  const north = (spec.site.orientation * Math.PI) / 180;
  const context = s.add('IFCGEOMETRICREPRESENTATIONCONTEXT', null, 'Model', int(3), 1e-5, m.axis2Placement3D({ origin: [0, 0, 0], angle: 0 }), s.add('IFCDIRECTION', [Math.sin(north), Math.cos(north)]));
  m.bodyContext = s.add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', 'Body', 'Model', DERIVED, DERIVED, DERIVED, DERIVED, context, null, enumValue('MODEL_VIEW'), null);
  m.axisContext = s.add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', 'Axis', 'Model', DERIVED, DERIVED, DERIVED, DERIVED, context, null, enumValue('GRAPH_VIEW'), null);
  const project = s.add('IFCPROJECT', m.guid(`${seed}:project`), m.ownerHistory, title, null, null, null, null, [context], units);

  // Site, then the building at its place on the site, then its storeys.
  const sitePlacement = m.localPlacement(null, { origin: [0, 0, 0], angle: 0 });
  const site = s.add('IFCSITE', m.guid(`${seed}:site`), m.ownerHistory, 'Site', null, null, sitePlacement, null, null, enumValue('ELEMENT'), null, null, null, null, null);
  const origin = spec.building?.origin ?? [0, 0];
  const buildingPlacement = m.localPlacement(sitePlacement, { origin: [origin[0], origin[1], 0], angle: 0 });
  const building = s.add('IFCBUILDING', m.guid(`${seed}:building`), m.ownerHistory, spec.building?.name ?? 'Building', null, null, buildingPlacement, null, null, enumValue('ELEMENT'), null, null, null);
  m.rel('IFCRELAGGREGATES', `${seed}:project-site`, project, [site]);
  m.rel('IFCRELAGGREGATES', `${seed}:site-building`, site, [building]);

  const storeys: StepRef[] = [];
  for (const layout of storeyLayouts(layouts)) {
    const level = layout.level;
    const id = level.levelId;
    const z = level.elevation;
    const storeyPlacement = m.localPlacement(buildingPlacement, { origin: [0, 0, z], angle: 0 });
    const storey = s.add('IFCBUILDINGSTOREY', m.guid(`${seed}:storey:${id}`), m.ownerHistory, level.name, null, null, storeyPlacement, null, null, enumValue('ELEMENT'), z);
    storeys.push(storey);
    counts.storeys++;
    const contained: StepRef[] = [];

    // Walls: their mitred outline from the plan, pushed up to the wall's height.
    const walls = new Map(level.walls.map((wall) => [wall.wallId, wall]));
    const wallRefs = new Map<string, { ref: StepRef; placement: StepRef; wall: Wall }>();
    for (const poly of layout.wallPolys) {
      const wall = walls.get(poly.wallId);
      if (!wall) continue;
      const frame = wallFrame(wall, 0);
      const ring = cleanRing(poly.polygon.map((p) => frameToLocal(frame, [p[0], p[1], 0])).map(([x, y]) => [x, y] as Vec2));
      if (ring.length === 0) continue;
      const placement = m.localPlacement(storeyPlacement, frame);
      const axis = m.axisRepresentation(m.polyline2([[0, 0], [frame.length, 0]], false));
      const body = m.bodyRepresentation('SweptSolid', [m.extrusion(m.polygonProfile(ring), 0, wall.height, WALL_COLOR)]);
      const ref = s.add('IFCWALL', m.guid(`${seed}:wall:${id}:${wall.wallId}`), m.ownerHistory, wall.wallId, null, null, placement, m.shape([axis, body]), wall.wallId, enumValue(wall.type === 'party' ? 'PARTITIONING' : 'STANDARD'));
      m.propertySet(`${seed}:wall:${id}:${wall.wallId}`, 'Pset_WallCommon', [['IsExternal', bool(wall.type === 'exterior')], ['LoadBearing', bool(wall.type !== 'interior')], ['Reference', identifier(wall.wallId)]], [ref]);
      m.lengthQuantities(`${seed}:wall:${id}:${wall.wallId}`, 'Qto_WallBaseQuantities', [['Length', frame.length], ['Width', wall.thickness], ['Height', wall.height]], [ref]);
      wallRefs.set(wall.wallId, { ref, placement, wall });
      contained.push(ref);
      counts.walls++;
    }

    // Doors and windows: a void through the wall, filled by the door or window.
    for (const opening of layout.openings) {
      const host = wallRefs.get(opening.wallId);
      if (!host) continue;
      contained.push(placeOpening(m, seed, id, opening, host));
      if (opening.kind === 'door') counts.doors++;
      else counts.windows++;
    }

    // A floor slab under each part of the footprint.
    layout.footprint.forEach((outline, i) => {
      const ring = cleanRing(outline as Vec2[]);
      if (ring.length === 0) return;
      const placement = m.localPlacement(storeyPlacement, { origin: [0, 0, 0], angle: 0 });
      const body = m.bodyRepresentation('SweptSolid', [m.extrusion(m.polygonProfile(ring), -SLAB_THICKNESS, SLAB_THICKNESS, SLAB_COLOR)]);
      const slab = s.add('IFCSLAB', m.guid(`${seed}:slab:${id}:${i}`), m.ownerHistory, `Floor ${level.name}`, null, null, placement, m.shape([body]), null, enumValue('FLOOR'));
      contained.push(slab);
      counts.slabs++;
    });

    // Spaces: one per room, with its name, use and floor area.
    const spaces: StepRef[] = [];
    for (const room of layout.rooms) {
      const ring = cleanRing(room.polygon as Vec2[]);
      if (ring.length === 0) continue;
      const placement = m.localPlacement(storeyPlacement, { origin: [0, 0, 0], angle: 0 });
      const body = m.bodyRepresentation('SweptSolid', [m.extrusion(m.polygonProfile(ring), 0, level.height, SPACE_COLOR)]);
      const space = s.add('IFCSPACE', m.guid(`${seed}:space:${id}:${room.roomId}`), m.ownerHistory, room.roomId, null, null, placement, m.shape([body]), room.label, enumValue('ELEMENT'), enumValue('SPACE'), null);
      const area = Math.abs(signedArea(ring));
      m.propertySet(`${seed}:space:${id}:${room.roomId}`, 'Pset_SpaceCommon', [['Reference', identifier(room.type)], ['Category', label(SPACE_KIND[room.type] ?? room.type)]], [space]);
      areaQuantity(m, `${seed}:space:${id}:${room.roomId}`, area, level.height, space);
      spaces.push(space);
      counts.spaces++;
    }
    if (spaces.length > 0) m.rel('IFCRELAGGREGATES', `${seed}:storey-spaces:${id}`, storey, spaces);
    // F-204: the services on this storey: each straight piece of a run a segment, in its colour.
    (options.services ?? [])
      .filter((r) => r.levelId === id)
      .forEach((r, ri) => {
        const rgb: [number, number, number] = [parseInt(r.color.slice(1, 3), 16) / 255, parseInt(r.color.slice(3, 5), 16) / 255, parseInt(r.color.slice(5, 7), 16) / 255];
        for (let i = 1; i < r.path3.length; i++) {
          const a = r.path3[i - 1]!;
          const b = r.path3[i]!;
          if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 0.02) continue;
          const { placement, length } = m.placementAlong(buildingPlacement, a, b);
          const body = m.bodyRepresentation('SweptSolid', [m.extrusion(m.circleProfile(Math.max(0.004, r.diameter / 2)), 0, length, { rgb, opacity: 1 })]);
          const type = r.kind === 'cable' ? 'IFCCABLESEGMENT' : r.kind === 'duct' ? 'IFCDUCTSEGMENT' : 'IFCPIPESEGMENT';
          const kind = r.kind === 'cable' ? 'CABLESEGMENT' : 'RIGIDSEGMENT';
          contained.push(s.add(type, m.guid(`${seed}:service:${id}:${ri}:${i}`), m.ownerHistory, r.name, null, null, placement, m.shape([body]), null, enumValue(kind)));
          counts.segments++;
        }
      });
    if (contained.length > 0) m.rel('IFCRELCONTAINEDINSPATIALSTRUCTURE', `${seed}:storey-contents:${id}`, contained, storey);
  }
  if (storeys.length > 0) m.rel('IFCRELAGGREGATES', `${seed}:building-storeys`, building, storeys);

  const textOut = s.serialize({
    description: 'ViewDefinition [ReferenceView]',
    fileName: `${spec.specId}.ifc`,
    timestamp: options.timestamp ?? '2026-01-01T00:00:00',
    author: '',
    organization: '',
    preprocessor: 'OpenArch3D compiler-ifc',
    originatingSystem: 'OpenArch3D',
    schema: 'IFC4',
  });
  return { text: textOut, counts };
}

function areaQuantity(m: IfcModel, seed: string, area: number, height: number, space: StepRef): void {
  const s = m.step;
  const set = s.add('IFCELEMENTQUANTITY', m.guid(`${seed}:qto:Qto_SpaceBaseQuantities`), m.ownerHistory, 'Qto_SpaceBaseQuantities', null, null, [
    s.add('IFCQUANTITYAREA', 'NetFloorArea', null, null, Math.round(area * 1000) / 1000, null),
    s.add('IFCQUANTITYLENGTH', 'Height', null, null, height, null),
  ]);
  m.rel('IFCRELDEFINESBYPROPERTIES', `${seed}:rel:Qto_SpaceBaseQuantities`, [space], set);
}

function placeOpening(m: IfcModel, seed: string, levelId: string, opening: Opening, host: { ref: StepRef; placement: StepRef; wall: Wall }): StepRef {
  const s = m.step;
  const sill = opening.kind === 'door' ? 0 : (opening.sillHeight ?? DEFAULT_SILL);
  const depth = host.wall.thickness + 0.02;
  const key = `${seed}:opening:${levelId}:${opening.openingId}`;
  // In the wall's frame: x along it from its start, y across it.
  const voidPlacement = m.localPlacement(host.placement, { origin: [0, 0, 0], angle: 0 });
  const voidBody = m.bodyRepresentation('SweptSolid', [m.extrusion(m.rectangleProfile(opening.width, depth, [opening.offset + opening.width / 2, 0]), sill, opening.height)]);
  const voidRef = s.add('IFCOPENINGELEMENT', m.guid(`${key}:void`), m.ownerHistory, `${opening.openingId} void`, null, null, voidPlacement, m.shape([voidBody]), null, enumValue('OPENING'));
  m.rel('IFCRELVOIDSELEMENT', `${key}:voids`, host.ref, voidRef);
  const fillPlacement = m.localPlacement(host.placement, { origin: [opening.offset, 0, sill], angle: 0 });
  const panel = opening.kind === 'door' ? 0.05 : 0.02;
  const fillBody = m.bodyRepresentation('SweptSolid', [m.extrusion(m.rectangleProfile(opening.width, panel, [opening.width / 2, 0]), 0, opening.height, opening.kind === 'door' ? DOOR_COLOR : GLASS_COLOR)]);
  const fill =
    opening.kind === 'door'
      ? s.add('IFCDOOR', m.guid(key), m.ownerHistory, opening.openingId, null, null, fillPlacement, m.shape([fillBody]), opening.openingId, opening.height, opening.width, enumValue('DOOR'), enumValue(opening.swing ? (opening.swing.endsWith('left') ? 'SINGLE_SWING_LEFT' : 'SINGLE_SWING_RIGHT') : 'NOTDEFINED'), null)
      : s.add('IFCWINDOW', m.guid(key), m.ownerHistory, opening.openingId, null, null, fillPlacement, m.shape([fillBody]), opening.openingId, opening.height, opening.width, enumValue('WINDOW'), enumValue('SINGLE_PANEL'), null);
  m.rel('IFCRELFILLSELEMENT', `${key}:fills`, voidRef, fill);
  m.propertySet(key, opening.kind === 'door' ? 'Pset_DoorCommon' : 'Pset_WindowCommon', [['Reference', identifier(opening.openingId)], ['IsExternal', bool(host.wall.type === 'exterior')]], [fill]);
  return fill;
}
