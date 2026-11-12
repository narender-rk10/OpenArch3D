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

/** Room types that serve a whole building, such as a stair and lift core, rather than one unit in it. */
export const SHARED_ROOM_TYPES: readonly RoomType[] = ['stair', 'lift', 'shaft', 'lobby', 'parking'];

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

const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, 'must be a colour such as #a1b2c3');
const Vector3Schema = z.tuple([finite, finite, finite]);
/** An object file is an address on this site, or in the editor's own furniture library. */
const OBJECT_SRC = /^(https:\/\/byrpxoiotywskoojsrzd\.supabase\.co\/storage\/v1\/object\/public\/items\/|https?:\/\/[^/]+\/api\/objects\/)/;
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
});

/** How the home looks. It changes nothing about the building, its checks or its drawings. */
export const DecorSchema = z.strictObject({
  /** Paint per wall, by face as the 3D editor names them. For a wall running east, face a looks south and face b north. */
  wallColors: z.record(z.string(), z.strictObject({ a: HexColorSchema.optional(), b: HexColorSchema.optional() })).optional(),
  objects: z.array(DecorObjectSchema).optional(),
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
/** Settings for photo-real renders (F-063). They change nothing about the building. */
const renderShape = z.strictObject({ sunIntensity: positive.max(20) });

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

/** F-155: a township, campus or city block. Coordinates are metres east and north. */
export const DistrictSchema = z.strictObject({
  name: z.string().min(1),
  boundary: z.array(PointSchema).min(3),
  roads: z.array(RoadSchema),
  rails: z.array(RailSchema),
  parcels: z.array(ParcelSchema),
  /** F-170: objects placed in the district, such as trains, vehicles and street furniture. */
  objects: z.array(PlacementSchema).optional(),
  /** F-172: real surroundings imported from a map. */
  context: ContextSchema.optional(),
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
export type DistrictContext = z.infer<typeof ContextSchema>;
export type Recipe = z.infer<typeof RecipeSchema>;
export type RecipePart = z.infer<typeof RecipePartSchema>;
export type ObjectDef = z.infer<typeof ObjectDefSchema>;
export type Placement = z.infer<typeof PlacementSchema>;
