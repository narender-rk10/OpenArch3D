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

export const LevelSchema = z.strictObject({
  levelId: SlugSchema,
  name: z.string().min(1),
  elevation: finite,
  height: positive,
  walls: z.array(WallSchema),
  rooms: z.array(RoomSchema),
  openings: z.array(OpeningSchema),
});

export const BuildingSpecSchema = z.strictObject({
  version: z.literal(SPEC_VERSION),
  specId: UlidSchema,
  units: z.enum(['metric', 'imperial']),
  site: z.strictObject({
    width: positive,
    depth: positive,
    setbacks: z.strictObject({ n: nonNegative, s: nonNegative, e: nonNegative, w: nonNegative }),
    orientation: finite,
  }),
  levels: z.array(LevelSchema),
  program: z.strictObject({ rooms: z.array(RoomProgramSchema) }),
  constraints: z.strictObject({
    budget: z.strictObject({ amount: nonNegative, currency: z.string().min(1) }).optional(),
    code: z.enum(['IRC2021', 'NBC2016', 'IBC2021', 'custom']).optional(),
    style: z.string().optional(),
    accessibility: z.enum(['ADA', 'none']).optional(),
    /** Most floor area allowed per unit of site area (FSI or FAR), from the user's local rules. */
    maxFsi: positive.optional(),
  }),
  metadata: z.strictObject({
    brief: z.string(),
    assumptions: z.array(z.string()),
    unresolved: z.array(z.string()),
  }),
});

export type Point = z.infer<typeof PointSchema>;
export type RoomType = z.infer<typeof RoomTypeSchema>;
export type RoomProgram = z.infer<typeof RoomProgramSchema>;
export type Wall = z.infer<typeof WallSchema>;
export type Room = z.infer<typeof RoomSchema>;
export type Opening = z.infer<typeof OpeningSchema>;
export type Level = z.infer<typeof LevelSchema>;
export type BuildingSpec = z.infer<typeof BuildingSpecSchema>;
