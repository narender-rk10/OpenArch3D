import { z } from 'zod';
import { SlugSchema, UlidSchema } from './contracts.js';
import { SPEC_VERSION } from './constants.js';

const finite = z.number().refine(Number.isFinite, 'must be a finite number');
const positive = finite.refine((n) => n > 0, 'must be greater than 0');
const nonNegative = finite.refine((n) => n >= 0, 'must be 0 or greater');

export const PointSchema = z.tuple([finite, finite]);

export const RoomTypeSchema = z.enum([
  'living',
  'dining',
  'kitchen',
  'bedroom',
  'bathroom',
  'corridor',
  'entry',
  'stair',
  'study',
  'storage',
  'utility',
  'office',
  'meeting',
  'reception',
  'lift',
  'shaft',
  'lobby',
  'parking',
]);

export const AdjacencySchema = z.strictObject({
  to: SlugSchema,
  strength: z.enum(['require', 'prefer']),
});

export const RoomProgramSchema = z.strictObject({
  roomId: SlugSchema,
  label: z.string().min(1),
  type: RoomTypeSchema,
  levelId: SlugSchema.optional(),
  minArea: positive.optional(),
  targetArea: positive.optional(),
  adjacency: z.array(AdjacencySchema).optional(),
  /** A point inside the room. It pins identity, so an edit cannot swap two similar rooms. */
  anchor: PointSchema.optional(),
  /** Set by the solver on a room that has absorbed others, such as a living room with an open kitchen. */
  includes: z.array(RoomTypeSchema).optional(),
  /** Ask for this room to be open to another, with no wall between. The solver merges them. */
  openTo: z.string().optional(),
  /** Ask for this room to have an outside wall facing this way. A preference, not a guarantee. */
  facing: z.enum(['north', 'south', 'east', 'west']).optional(),
  /** Material ids that override the room type's default finishes. */
  finishes: z
    .strictObject({
      floor: z.string().min(1).optional(),
      ceiling: z.string().min(1).optional(),
    })
    .optional(),
});

export const WallSchema = z.strictObject({
  wallId: SlugSchema,
  start: PointSchema,
  end: PointSchema,
  thickness: positive,
  height: positive,
  type: z.enum(['exterior', 'interior', 'party']),
});

export const RoomSchema = z.strictObject({
  roomId: SlugSchema,
  label: z.string().min(1),
  type: RoomTypeSchema,
  /** Derived by compiler-2d. An authored polygon is accepted here and then ignored. */
  polygon: z.array(PointSchema),
});

export const OpeningSchema = z.strictObject({
  openingId: SlugSchema,
  kind: z.enum(['door', 'window']),
  wallId: SlugSchema,
  offset: nonNegative,
  width: positive,
  height: positive,
  sillHeight: nonNegative.optional(),
  swing: z.enum(['in-left', 'in-right', 'out-left', 'out-right']).optional(),
});

/**
 * A balcony standing out from an exterior wall, with a slab and a balustrade on its open sides.
 * It is open to the sky or to the balcony above, so it is not a room and adds no floor area.
 */
export const BalconySchema = z.strictObject({
  balconyId: SlugSchema,
  wallId: SlugSchema,
  /** Where it starts along the wall, from the wall's start point, as for an opening. */
  offset: nonNegative,
  width: positive,
  /** How far it reaches out from the outside face of the wall. */
  depth: positive,
});

export const LevelSchema = z.strictObject({
  levelId: SlugSchema,
  name: z.string().min(1),
  elevation: finite,
  height: positive,
  walls: z.array(WallSchema),
  rooms: z.array(RoomSchema),
  openings: z.array(OpeningSchema),
  balconies: z.array(BalconySchema).optional(),
  /**
   * This level is the typical floor for storeys `from` to `to`, counted from 0 at the bottom. Its
   * elevation is that of storey `from`, and each copy sits one `height` above the one below it.
   */
  repeat: z.strictObject({ from: z.int().min(0), to: z.int().min(1) }).optional(),
});

// Both cases spelled out: a JSON Schema pattern has no `i` flag, so tools that publish this schema would
// refuse a colour in capitals that the plan itself accepts.
const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour such as #a1b2c3');
const Vector3Schema = z.tuple([finite, finite, finite]);
/**
 * An object file is a model in the 3D editor's own furniture library (`/items/<name>/model.glb`, served by
 * this site), one of the walkthrough's scanned pieces (`/real/<piece>.glb`), or one uploaded here. Projects saved before the library moved here still name the
 * upstream library's storage address, and stay valid.
 */
const OBJECT_SRC = /^(\/items\/[a-z0-9-]+\/model\.glb$|\/real\/[a-z-]+\.glb$|\/api\/objects\/[a-z0-9-]+\.glb$|https:\/\/byrpxoiotywskoojsrzd\.supabase\.co\/storage\/v1\/object\/public\/items\/|https?:\/\/[^/]+\/api\/objects\/)/;
const MAX_EDITOR_LAYER_CHARS = 2_000_000;

/** One thing standing in the home, such as a sofa, a person or a pet. Coordinates: +x east, +y up, +z south, from the level's floor. */
export const DecorObjectSchema = z.strictObject({
  objectId: z.string().min(1),
  name: z.string(),
  levelId: SlugSchema,
  src: z.string().regex(OBJECT_SRC, 'must be a model from the library or uploaded to this site'),
  position: Vector3Schema,
  rotation: Vector3Schema,
  scale: Vector3Schema,
  /** Corrections that seat the model on the floor at its real size. */
  model: z.strictObject({ offset: Vector3Schema, rotation: Vector3Schema, scale: Vector3Schema }),
  /** F-269: its width, height and depth in metres, before `scale`; it stands with its foot at `position` and faces +z. */
  size: Vector3Schema.optional(),
  /** F-269: what it stands on or hangs from, so that moving it keeps it there. */
  on: z.enum(['floor', 'wall', 'ceiling']).optional(),
});

/** How the home looks. It changes nothing about the building, its checks or its drawings. */
export const DecorSchema = z.strictObject({
  /** Paint per wall, by face as the 3D editor names them. For a wall running east, face a looks south and face b north. */
  wallColors: z.record(z.string(), z.strictObject({ a: HexColorSchema.optional(), b: HexColorSchema.optional() })).optional(),
  /**
   * F-274: what a wall, door or window is painted or covered with: a colour, or a surface of the catalogue. A wall's is
   * for one side of it, and for the part one room sees when roomId is given. Floors and ceilings keep theirs with their room.
   */
  paint: z
    .array(
      z.union([
        z.strictObject({ wallId: SlugSchema, face: z.enum(['a', 'b']), roomId: SlugSchema.optional(), finish: z.string().min(1).max(80) }),
        z.strictObject({ openingId: SlugSchema, finish: z.string().min(1).max(80) }),
      ]),
    )
    .max(5000)
    .optional(),
  objects: z.array(DecorObjectSchema).max(1000).optional(),
  /** F-269: rooms arranged by hand. Their loose furniture is all in `objects`; none is put there automatically. */
  arranged: z.array(SlugSchema).max(500).optional(),
  /** Everything else the 3D editor needs to reopen as it was left. Only the editor reads it. */
  editor: z
    .strictObject({
      nodes: z.record(z.string(), z.unknown()),
      paint: z.record(z.string(), z.record(z.string(), z.unknown())),
      materials: z.record(z.string(), z.unknown()).optional(),
    })
    .refine((layer) => JSON.stringify(layer).length <= MAX_EDITOR_LAYER_CHARS, 'has too many objects to save')
    .optional(),
});

export const BuildingUseSchema = z.enum([
  'residential',
  'office',
  'retail',
  'hospitality',
  'clinic',
  'school',
  'warehouse',
  'mixed',
]);

/** A flat, an office suite or a shop: rooms that are sold or let together. */
export const UnitSchema = z.strictObject({
  unitId: SlugSchema,
  name: z.string().min(1),
  kind: z.enum(['home', 'flat', 'office', 'shop', 'suite']),
  /** Program rooms in this unit. A room in no unit is a shared part of the building. */
  roomIds: z.array(SlugSchema).min(1),
});

/** Which building of a project a `BuildingSpec` is, and what it holds besides rooms. */
export const BuildingContextSchema = z.strictObject({
  buildingId: SlugSchema,
  name: z.string().min(1),
  use: BuildingUseSchema,
  /** Where the building's own [0, 0] sits on the site, in metres east and north. */
  origin: PointSchema,
  units: z.array(UnitSchema),
});

const metadataShape = z.strictObject({
  brief: z.string(),
  assumptions: z.array(z.string()),
  unresolved: z.array(z.string()),
  /** F-160: the pictures a plan was read from, one per floor, to show faded under it while it is corrected. */
  references: z
    .array(
      z.strictObject({
      /** The stored file. */
      src: z.string().min(1),
      levelId: SlugSchema,
      /** Where the building's outer walls are in the picture, as shares of its width and height from the top left. */
      box: z.tuple([finite, finite, finite, finite]),
      /** The same walls in the plan, metres: west, south, east, north. */
      outline: z.tuple([finite, finite, finite, finite]),
      }),
    )
    .optional(),
});
const siteShape = z.strictObject({
  width: positive,
  depth: positive,
  setbacks: z.strictObject({ n: nonNegative, s: nonNegative, e: nonNegative, w: nonNegative }),
  orientation: finite,
});
const constraintsShape = z.strictObject({
  budget: z.strictObject({ amount: nonNegative, currency: z.string().min(1) }).optional(),
  code: z.enum(['IRC2021', 'NBC2016', 'IBC2021', 'custom']).optional(),
  style: z.string().optional(),
  accessibility: z.enum(['ADA', 'none']).optional(),
  /** Most floor area allowed per unit of site area (FSI or FAR), from the user's local rules. */
  maxFsi: positive.optional(),
});
/** F-176: the weather and time of day pictures, the 3D view and the walkthrough show. */
export const MoodSchema = z.enum(['sunny', 'summer', 'cloudy', 'rainy', 'winter', 'evening', 'night']);
/** Settings for pictures (F-063, F-176). They change nothing about the building. */
const renderShape = z.strictObject({ sunIntensity: positive.max(20).optional(), mood: MoodSchema.optional() });

/**
 * F-199: a building's services, electrical wiring and plumbing, as points on the plan. The runs between
 * them (cables, pipes) are always routed again from these, so editing a point re-routes its run.
 */
export const ELECTRIC_KINDS = ['socket', 'socket2', 'socket_wet', 'power', 'switch', 'switch2', 'light', 'light_wall', 'fan', 'ac', 'geyser', 'data', 'outdoor', 'junction'] as const;
export const CIRCUIT_KINDS = ['light', 'socket', 'power', 'wet', 'ac', 'outdoor'] as const;
export const FIXTURE_KINDS = ['wc', 'basin', 'shower', 'bath', 'sink', 'washer', 'dishwasher', 'tap'] as const;
export const PLUMB_KINDS = ['fixture', 'tank', 'entry', 'pump', 'geyser', 'manifold', 'stack', 'trap', 'outlet'] as const;
const ServiceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
export const ElectricPointSchema = z.strictObject({
  id: ServiceIdSchema,
  kind: z.enum(ELECTRIC_KINDS),
  levelId: SlugSchema,
  at: PointSchema,
  /** Metres above the floor. */
  height: nonNegative.max(10),
  circuitId: ServiceIdSchema.optional(),
  label: z.string().max(60).optional(),
  powerW: nonNegative.max(20000).optional(),
});
export const CircuitSchema = z.strictObject({
  id: ServiceIdSchema,
  name: z.string().min(1).max(60),
  kind: z.enum(CIRCUIT_KINDS),
  breaker: z.strictObject({ type: z.enum(['MCB', 'RCBO', 'RCD']), rating: z.number().int().min(2).max(125) }),
  /** Cores x square millimetres, such as 3x2.5. */
  cable: z.string().regex(/^[1-9]x\d+(\.\d+)?$/),
});
export const ElectricalSchema = z.strictObject({
  panel: z.strictObject({ levelId: SlugSchema, at: PointSchema, height: nonNegative.max(10).optional() }),
  points: z.array(ElectricPointSchema).max(600),
  circuits: z.array(CircuitSchema).max(60),
  /** Volts at the board: 230 single phase by default. */
  supply: z.enum(['single', 'three']).default('single'),
  notes: z.array(z.string().max(300)).max(12).default([]),
});
export const PlumbNodeSchema = z.strictObject({
  id: ServiceIdSchema,
  kind: z.enum(PLUMB_KINDS),
  fixture: z.enum(FIXTURE_KINDS).optional(),
  levelId: SlugSchema,
  at: PointSchema,
  height: nonNegative.max(30).optional(),
  /** Whether a fixture takes hot water. */
  hot: z.boolean().optional(),
  label: z.string().max(60).optional(),
});
export const PlumbingSchema = z.strictObject({
  nodes: z.array(PlumbNodeSchema).max(400),
  /** Where hot water comes from: a geyser in each wet room, one central heater, solar, or none. */
  hotWater: z.enum(['geyser', 'central', 'solar', 'none']).default('geyser'),
  notes: z.array(z.string().max(300)).max(12).default([]),
});
/** F-201: the region whose standards the services and utilities are designed to. */
export const CodeRegionSchema = z.enum(['IN', 'US', 'EU']);

/** F-228: one row of a sizing table: a pipe bore, mm, and the most it may carry. */
const SizeRowSchema = z.strictObject({ dia: z.number().int().min(25).max(300), max: z.number().positive().max(10000) });
/**
 * F-228: the country's own design figures for the services, as the AI gave them with their source. Each one
 * given replaces the cited figure of the region's rule set; what is left out keeps it.
 */
export const ServiceRulesSchema = z.strictObject({
  /** The codes and tables the figures come from, as the AI named them. */
  source: z.string().min(2).max(400),
  country: z.string().max(80).optional(),
  model: z.string().max(80).optional(),
  askedAt: z.string().max(40).optional(),
  notes: z.string().max(600).optional(),
  /** Fastest water in a supply pipe, m/s. */
  maxVelocity: z.number().min(0.5).max(4).optional(),
  /** Least head at the highest outlet, metres of water. */
  minHead: z.number().min(0.5).max(40).optional(),
  /** Soil stack and horizontal branch capacities, drainage fixture units by bore. */
  stack: z.array(SizeRowSchema).min(1).max(8).optional(),
  branch: z.array(SizeRowSchema).min(1).max(8).optional(),
  /** Longest drain from a fixture's trap to its vent, metres, by the drain's bore. */
  trapArm: z.array(z.strictObject({ dia: z.number().int().min(25).max(300), maxM: z.number().min(0.3).max(20) })).min(1).max(8).optional(),
  /** Most voltage drop from the meter to the farthest point, per cent. */
  maxDropPct: z.number().min(1).max(10).optional(),
  /** Above this demand a home takes a three-phase supply, kW. */
  threePhaseAboveKw: z.number().min(2).max(100).optional(),
  /** Prospective fault current at the supply's cut-out, kA. */
  faultKa: z.number().min(1).max(50).optional(),
});

/** F-203: the other systems of a building, laid out from its plan by the rules. */
export const EXTRA_SYSTEMS = ['hvac', 'tanks', 'lowvoltage', 'solar', 'earthing', 'fire', 'gas'] as const;
export const ExtrasSchema = z.strictObject({
  systems: z.array(z.enum(EXTRA_SYSTEMS)).min(1),
  /** Rooms to air-condition, by id; by default the bedrooms and living rooms. */
  acRooms: z.array(SlugSchema).optional(),
  /** People living there, for water storage; by default two a bedroom. */
  people: z.number().int().min(1).max(500).optional(),
  /** Rooftop solar to fit, kWp; by default what half the roof takes. */
  solarKwp: z.number().positive().max(1000).optional(),
  /** A battery with the solar, for power cuts. */
  battery: z.boolean().optional(),
  /** F-207: split units in each room, or one ducted unit a floor with supply ducts to the rooms. */
  acType: z.enum(['split', 'ducted']).optional(),
  /** Piped gas from the street, or an LPG cylinder bank. */
  gasSource: z.enum(['piped', 'lpg']).optional(),
});

/**
 * F-237: one straight piece of a pipe, duct or cable moved by hand: which run and piece, how far, and where its
 * two ends were, so a move that no longer fits its run is left out.
 */
export const RunMoveSchema = z.strictObject({
  run: z.string().min(1).max(120),
  leg: z.number().int().min(0).max(200),
  by: z.tuple([z.number().min(-100).max(100), z.number().min(-100).max(100), z.number().min(-100).max(100)]),
  was: z.array(z.number()).length(6),
});

export const ServicesSchema = z.strictObject({
  electrical: ElectricalSchema.optional(),
  plumbing: PlumbingSchema.optional(),
  /** F-203: air conditioning, tanks, low voltage, solar, earthing, fire detection and gas. */
  extras: ExtrasSchema.optional(),
  /** F-237: pipes, ducts and cables moved by hand, in the order they were moved. */
  moves: z.array(RunMoveSchema).max(300).optional(),
  /** F-201: whose standards; India by default. */
  code: CodeRegionSchema.optional(),
  /** F-228: the country's own figures, from the AI with their source, over the region's cited ones. */
  rules: ServiceRulesSchema.optional(),
  /** How they were made: by the model from a description, by the rules from the plan, or edited by hand since. */
  source: z.enum(['model', 'rules', 'edited']).optional(),
  brief: z.string().max(4000).optional(),
});

/** One building of a project, as it is stored. */
export const BuildingSchema = z.strictObject({
  buildingId: SlugSchema,
  name: z.string().min(1),
  use: BuildingUseSchema,
  origin: PointSchema,
  levels: z.array(LevelSchema),
  program: z.strictObject({ rooms: z.array(RoomProgramSchema) }),
  units: z.array(UnitSchema),
  decor: DecorSchema.optional(),
  services: ServicesSchema.optional(),
});

/** What a parcel of a district is for (F-155). */
export const ZoneSchema = z.enum(['residential', 'commercial', 'office', 'mixed', 'school', 'civic', 'industrial', 'park', 'parking']);

/** A road by its centre line, in metres east and north on the district. */
export const RoadSchema = z.strictObject({
  roadId: SlugSchema,
  name: z.string().min(1).optional(),
  kind: z.enum(['highway', 'avenue', 'street', 'lane']),
  centerline: z.array(PointSchema).min(2),
  /** Kerb to kerb, footpaths included. */
  width: positive.refine((n) => n <= 80, 'must be at most 80 m'),
  lanes: z.number().int().min(1).max(12).optional(),
});

/** A rail, metro or tram line by its centre line. */
export const RailSchema = z.strictObject({
  railId: SlugSchema,
  name: z.string().min(1).optional(),
  kind: z.enum(['rail', 'metro', 'tram']),
  centerline: z.array(PointSchema).min(2),
  tracks: z.number().int().min(1).max(4),
  /** A line in the air or under the ground may cross parcels; one on the ground may not. */
  level: z.enum(['ground', 'elevated', 'underground']).optional(),
});

/** Building massing on a parcel before it is designed: how much of the plot it covers, and how high. */
export const MassingSchema = z.strictObject({
  floors: z.number().int().min(1).max(200),
  /** Share of the plot, inside its setback, that the building covers. */
  coverage: positive.refine((n) => n <= 1, 'must be at most 1'),
  floorHeight: positive.refine((n) => n <= 10, 'must be at most 10 m').optional(),
});

/** A plot of a district: its outline, zone, setback and either massing or a designed building. */
export const ParcelSchema = z.strictObject({
  parcelId: SlugSchema,
  name: z.string().min(1).optional(),
  polygon: z.array(PointSchema).min(3),
  zone: ZoneSchema,
  /** Distance kept clear of building along every edge. */
  setback: nonNegative.refine((n) => n <= 50, 'must be at most 50 m').optional(),
  massing: MassingSchema.optional(),
  /** A building of this project designed in full on this parcel. */
  buildingId: SlugSchema.optional(),
});

// F-170: any object, described as parts.

const Vec3Schema = z.tuple([finite, finite, finite]);
const HexColourSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour like #aabbcc');

/** One finish of an object: a colour, how rough or metallic it is, and whether it is glass. */
export const RecipeMaterialSchema = z.strictObject({
  color: HexColourSchema,
  roughness: z.number().min(0).max(1).optional(),
  metalness: z.number().min(0).max(1).optional(),
  glass: z.boolean().optional(),
});

const partBase = {
  /** Centre of the part, in metres: x across, y along (the object's front faces +y), z up from the ground. */
  at: Vec3Schema,
  /** Turns about x, y and z, in degrees. */
  rotate: Vec3Schema.optional(),
  material: z.string().min(1).max(40),
  /** A cut takes its shape out of every solid part but glass, as a door or window opening does. */
  cut: z.boolean().optional(),
  /** Copies of the part, each `step` metres on from the last, as for windows or wheels. */
  repeat: z.strictObject({ count: z.number().int().min(2).max(60), step: Vec3Schema }).optional(),
};
const length = finite.refine((n) => n > 0 && n <= 200, 'must be more than 0 and at most 200 m');

export const RecipePartSchema = z.discriminatedUnion('shape', [
  z.strictObject({ shape: z.literal('box'), size: z.tuple([length, length, length]), ...partBase }),
  z.strictObject({
    shape: z.literal('cylinder'),
    radius: length,
    /** Narrower or wider at the far end, for a cone or a tapered post. */
    radiusEnd: finite.refine((n) => n >= 0 && n <= 200, 'must be 0 to 200 m').optional(),
    length,
    /** The direction the cylinder runs. */
    axis: z.enum(['x', 'y', 'z']),
    ...partBase,
  }),
  z.strictObject({ shape: z.literal('sphere'), radius: length, ...partBase }),
  z.strictObject({
    shape: z.literal('extrude'),
    /** An outline drawn in the part's own x-y plane, pushed `length` metres along z. */
    outline: z.array(PointSchema).min(3).max(64),
    length,
    ...partBase,
  }),
]);

/** How to build an object: its parts and finishes. Sizes are metres; the ground is z = 0. */
export const RecipeSchema = z.strictObject({
  parts: z.array(RecipePartSchema).min(1).max(240),
  materials: z.record(z.string().min(1).max(40), RecipeMaterialSchema),
});

/** An object a project can place, built from its recipe the same way every time. */
export const ObjectDefSchema = z.strictObject({
  defId: SlugSchema,
  name: z.string().min(1).max(80),
  /** The words it was made from, kept so it can be made again or changed. */
  prompt: z.string().max(1000).optional(),
  recipe: RecipeSchema,
});

/** Where an object stands in the district: at a point, or along a road or line. */
export const PlacementSchema = z.strictObject({
  placeId: SlugSchema,
  defId: SlugSchema,
  /** A point in district metres, or a place along a road or rail line from 0 (its start) to 1 (its end). */
  at: z.union([PointSchema, z.strictObject({ along: SlugSchema, t: z.number().min(0).max(1), offset: finite.optional() })]),
  /** Degrees anticlockwise from facing north. Along a road or line, added to its direction. */
  rotation: finite.optional(),
  /** Height of its base above the ground. On an elevated line, its deck is used. */
  elevation: finite.optional(),
});

/** F-172: what already stands round a site, as imported from a map: kept apart from what is designed. */
export const ContextSchema = z.strictObject({
  /** Where it came from, as the credit to show, such as "© OpenStreetMap contributors". */
  source: z.string().min(1),
  /** The map point at the district's [0, 0], so imports line up with each other. */
  origin: z.strictObject({ lat: finite, lng: finite }).optional(),
  buildings: z.array(
    z.strictObject({
      outline: z.array(PointSchema).min(3),
      height: positive.refine((n) => n <= 500, 'must be at most 500 m'),
      /** True when the map gave no height and one was estimated. */
      estimated: z.boolean().optional(),
      name: z.string().optional(),
    }),
  ),
  areas: z.array(z.strictObject({ kind: z.enum(['park', 'water', 'platform']), polygon: z.array(PointSchema).min(3), name: z.string().optional() })),
  labels: z.array(z.strictObject({ text: z.string().min(1), at: PointSchema })),
});

/** F-200: the networks a city's utilities can have, under and along its roads. */
export const UTILITY_NETWORKS = ['water', 'sewer', 'storm', 'power', 'streetlight', 'gas', 'telecom', 'waste'] as const;
/** F-200: the plants and stations the networks start or end at. */
export const FACILITY_KINDS = ['reservoir', 'treatment', 'stp', 'outfall', 'substation', 'gas_station', 'exchange', 'transfer', 'fire_station', 'bus_depot'] as const;

/** A plant or station of the utilities, where the designer put it. */
export const FacilitySchema = z.strictObject({
  facilityId: SlugSchema,
  kind: z.enum(FACILITY_KINDS),
  at: PointSchema,
  name: z.string().min(1).max(80).optional(),
});

/**
 * F-200: a city's utilities: which networks it has and where their plants stand. The mains themselves are
 * always laid again from these and the roads and plots, so they can never disagree with the plan.
 */
export const UtilitiesSchema = z.strictObject({
  networks: z.array(z.enum(UTILITY_NETWORKS)).min(1),
  facilities: z.array(FacilitySchema),
  /** Design rainfall for the storm drains, in mm an hour. */
  rainIntensity: z.number().positive().max(300).optional(),
  /** Rain in a year, in mm, for what roofs and parks can harvest. */
  annualRain: z.number().positive().max(12000).optional(),
  /** F-201: whose standards; India by default. */
  code: CodeRegionSchema.optional(),
  /** F-205: the lie of the land: a terrain grid from a map, or a stated even fall. Level when absent. */
  ground: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('grid'), source: z.string().max(200), origin: PointSchema, cell: z.number().positive(), cols: z.number().int().min(2).max(400), rows: z.number().int().min(2).max(400), z: z.array(z.number()).max(160_000) }),
      z.strictObject({ kind: z.literal('plane'), source: z.string().max(200), z0: z.number(), slope: z.tuple([z.number().min(-0.2).max(0.2), z.number().min(-0.2).max(0.2)]) }),
    ])
    .optional(),
  /** F-201: water round the clock, or for some hours a day; the peak factors differ. */
  supply: z.enum(['24x7', 'intermittent']).optional(),
  source: z.enum(['model', 'rules', 'edited']).optional(),
  brief: z.string().max(4000).optional(),
  notes: z.array(z.string().max(400)).max(30).optional(),
});

/** F-272: a catalogue piece or an uploaded model standing outdoors in the area, such as a tree or a car. */
export const OutdoorItemSchema = z.strictObject({
  itemId: SlugSchema,
  name: z.string().min(1).max(200),
  src: z.string().regex(OBJECT_SRC, 'must be a model from the library or uploaded to this site'),
  /** The middle of its foot, metres east and north. */
  at: PointSchema,
  /** Radians anticlockwise, seen from above; at 0 its front looks south. */
  turn: finite,
  /** Times its own width, height and depth. */
  scale: Vector3Schema,
  /** Width, height and depth in metres, before `scale`. */
  size: Vector3Schema,
  model: z.strictObject({ offset: Vector3Schema, rotation: Vector3Schema, scale: Vector3Schema }),
});

/** F-173: how big the outer area is, from a single site to a whole country. Only names and defaults depend on it. */
export const AreaScaleSchema = z.enum(['site', 'campus', 'neighbourhood', 'city', 'region', 'country']);

/**
 * F-155, F-173: the outer area of a project, of any size: a site, a campus, a neighbourhood, a city or
 * more. Stored as `district` for the projects saved before F-173. Coordinates are metres east and north.
 */
export const DistrictSchema = z.strictObject({
  name: z.string().min(1),
  /** F-173: absent on areas saved before it, which read as a neighbourhood. */
  scale: AreaScaleSchema.optional(),
  boundary: z.array(PointSchema).min(3),
  roads: z.array(RoadSchema),
  rails: z.array(RailSchema),
  parcels: z.array(ParcelSchema),
  /** F-170: objects placed in the district, such as trains, vehicles and street furniture. */
  objects: z.array(PlacementSchema).optional(),
  /** F-272: catalogue pieces and uploaded models placed outdoors. */
  items: z.array(OutdoorItemSchema).max(1000).optional(),
  /** F-172: real surroundings imported from a map. */
  context: ContextSchema.optional(),
  /** F-200: water, sewers, drains, power, lights, gas, telecom and waste for the whole area. */
  utilities: UtilitiesSchema.optional(),
});

/**
 * F-188: a whole scene written in three.js by the assistant: the words it was made from, and its code.
 * The code is a `build({ THREE, kit, seed })` function; it is checked and run apart, never in the app.
 */
export const SceneCodeSchema = z.strictObject({
  prompt: z.string().min(1).max(4000),
  code: z.string().min(1).max(200_000),
  /** The scene moves (its build gives an `update`), so walkthroughs run its code live. */
  animated: z.boolean(),
  /** The seed its random numbers come from, so it comes out the same every time. */
  seed: z.number().int().min(0).max(2 ** 31 - 1),
});

/** F-195: the look of a project in words, written from its reference pictures; every design task reads it. */
export const StyleBibleSchema = z.strictObject({
  summary: z.string().max(600),
  palette: z.array(HexColorSchema).max(8),
  materials: z.array(z.string().max(80)).max(10),
  windows: z.string().max(200),
  roofs: z.string().max(200),
  era: z.string().max(120),
  furniture: z.string().max(300),
  light: z.string().max(200),
});

/** F-194: one designed part of a project, as the orchestrator's registry keeps it. */
export const DesignPartSchema = z.strictObject({
  partId: SlugSchema,
  kind: z.enum(['interior', 'exterior', 'site', 'building', 'copy', 'services', 'utilities', 'room', 'street']),
  title: z.string().min(1).max(200),
  /** The fingerprint of what it was made from: the same key means it need not be made again. */
  key: z.string().min(1).max(64),
  version: z.int().min(1),
  /** What it decided, for parts that are choices (finishes, colours, words). */
  value: z.record(z.string(), z.unknown()).optional(),
  /** Its three.js code, for parts that are built (a garden, a park). The same contract as F-188's scenes. */
  code: z.string().max(200_000).optional(),
  /** Where a built part stands: metres east and north on the site, and its turn in degrees. */
  place: z.strictObject({ at: PointSchema, rotation: finite.optional() }).optional(),
  /** The critic's score out of 10 against the references, when it was judged. */
  score: z.number().min(0).max(10).optional(),
  /** A plain stand-in kept because the part could not be made well enough. */
  fallback: z.boolean().optional(),
  notes: z.array(z.string().max(400)).max(10),
  /** The model that made it. */
  model: z.string().max(120).optional(),
  madeAt: z.string().max(40),
  /** Earlier versions, newest first, kept as their scores; the project's own versions keep the rest. */
  history: z.array(z.strictObject({ version: z.int().min(1), score: z.number().min(0).max(10).optional(), madeAt: z.string().max(40) })).max(5),
});

/** F-194 to F-196: how a project was designed: its route, its style bible, references and parts. */
export const DesignSchema = z.strictObject({
  scope: z.enum(['room', 'flat', 'house', 'building', 'township', 'city']),
  title: z.string().min(1).max(80),
  style: z.string().max(400),
  outputs: z.array(z.enum(['plan', '3d', 'tour', 'video', 'marketing', 'electrical', 'plumbing', 'utilities'])),
  bible: StyleBibleSchema.optional(),
  /** The stored reference pictures every task was given. */
  references: z.array(z.string().min(1).max(300)).max(8),
  /** F-261: what each of them shows, in the same order. */
  shows: z.array(z.enum(['building', 'street', 'park', 'ride', 'room', 'plan', 'other'])).max(8).optional(),
  parts: z.array(DesignPartSchema).max(200),
  /** F-206: standard furniture from the catalogue, or each room furnished richly in code. */
  look: z.enum(['standard', 'rich']).optional(),
  /** The built parts stitched into one scene, shown round the buildings in the tour. Up to eight parts of a scene's size each. */
  dressing: SceneCodeSchema.extend({
    prompt: z.string().min(1).max(4000),
    code: z.string().min(1).max(1_700_000),
    /** F-206: it furnishes rooms, so the catalogue furniture gives way to it. */
    rich: z.boolean().optional(),
    /** The rooms it furnished, by id: only these give up their catalogue furniture. */
    rooms: z.array(z.string().max(80)).max(400).optional(),
  }).optional(),
});

/**
 * The stored document (v2): a site holding one or more buildings. Compilers take one building at
 * a time, as a `BuildingSpec` from `buildingSpec()`.
 */
export const ProjectSpecSchema = z.strictObject({
  version: z.literal(SPEC_VERSION),
  specId: UlidSchema,
  units: z.enum(['metric', 'imperial']),
  site: siteShape,
  buildings: z.array(BuildingSchema),
  constraints: constraintsShape,
  metadata: metadataShape,
  render: renderShape.optional(),
  /** The district round the buildings, when the project is a township or city block. */
  district: DistrictSchema.optional(),
  /** F-170: objects this project has made, to place in it. */
  catalog: z.array(ObjectDefSchema).optional(),
  /** F-188: a scene the assistant wrote in three.js, shown instead of buildings compiled from plans. */
  scene: SceneCodeSchema.optional(),
  /** F-194: how the orchestrator designed it, part by part. */
  design: DesignSchema.optional(),
});

/** One building with the project fields it needs: what every compiler takes. */
export const BuildingSpecSchema = z.strictObject({
  version: z.literal(SPEC_VERSION),
  specId: UlidSchema,
  units: z.enum(['metric', 'imperial']),
  site: siteShape,
  levels: z.array(LevelSchema),
  program: z.strictObject({ rooms: z.array(RoomProgramSchema) }),
  constraints: constraintsShape,
  metadata: metadataShape,
  render: renderShape.optional(),
  decor: DecorSchema.optional(),
  services: ServicesSchema.optional(),
  /** Which building this is. Absent on a spec made for one building that is not yet in a project. */
  building: BuildingContextSchema.optional(),
});

export type Point = z.infer<typeof PointSchema>;
export type RoomType = z.infer<typeof RoomTypeSchema>;
export type RoomProgram = z.infer<typeof RoomProgramSchema>;
export type Wall = z.infer<typeof WallSchema>;
export type Room = z.infer<typeof RoomSchema>;
export type Opening = z.infer<typeof OpeningSchema>;
export type Level = z.infer<typeof LevelSchema>;
export type Balcony = z.infer<typeof BalconySchema>;
export type Decor = z.infer<typeof DecorSchema>;
export type DecorObject = z.infer<typeof DecorObjectSchema>;
export type OutdoorItem = z.infer<typeof OutdoorItemSchema>;
export type BuildingSpec = z.infer<typeof BuildingSpecSchema>;
export type BuildingUse = z.infer<typeof BuildingUseSchema>;
export type Unit = z.infer<typeof UnitSchema>;
export type BuildingContext = z.infer<typeof BuildingContextSchema>;
export type Building = z.infer<typeof BuildingSchema>;
export type ProjectSpec = z.infer<typeof ProjectSpecSchema>;
export type Zone = z.infer<typeof ZoneSchema>;
export type Road = z.infer<typeof RoadSchema>;
export type Rail = z.infer<typeof RailSchema>;
export type Massing = z.infer<typeof MassingSchema>;
export type Parcel = z.infer<typeof ParcelSchema>;
export type District = z.infer<typeof DistrictSchema>;
export type Utilities = z.infer<typeof UtilitiesSchema>;
export type Extras = z.infer<typeof ExtrasSchema>;
export type ExtraSystem = (typeof EXTRA_SYSTEMS)[number];
export type CodeRegion = z.infer<typeof CodeRegionSchema>;
export type Facility = z.infer<typeof FacilitySchema>;
export type UtilityNetwork = (typeof UTILITY_NETWORKS)[number];
export type FacilityKind = (typeof FACILITY_KINDS)[number];
export type AreaScale = z.infer<typeof AreaScaleSchema>;
export type Mood = z.infer<typeof MoodSchema>;
export type DistrictContext = z.infer<typeof ContextSchema>;
export type Recipe = z.infer<typeof RecipeSchema>;
export type SceneCode = z.infer<typeof SceneCodeSchema>;
export type StyleBible = z.infer<typeof StyleBibleSchema>;
export type DesignPart = z.infer<typeof DesignPartSchema>;
export type Design = z.infer<typeof DesignSchema>;
export type RecipePart = z.infer<typeof RecipePartSchema>;
export type ObjectDef = z.infer<typeof ObjectDefSchema>;
export type Placement = z.infer<typeof PlacementSchema>;
export type Services = z.infer<typeof ServicesSchema>;
export type RunMove = z.infer<typeof RunMoveSchema>;
export type ServiceRules = z.infer<typeof ServiceRulesSchema>;
export type Electrical = z.infer<typeof ElectricalSchema>;
export type ElectricPoint = z.infer<typeof ElectricPointSchema>;
export type ElectricKind = ElectricPoint['kind'];
export type Circuit = z.infer<typeof CircuitSchema>;
export type Plumbing = z.infer<typeof PlumbingSchema>;
export type PlumbNode = z.infer<typeof PlumbNodeSchema>;
export type FixtureKind = (typeof FIXTURE_KINDS)[number];
