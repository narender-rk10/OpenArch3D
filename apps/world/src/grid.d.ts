export type Solid = (x: number, y: number, z: number) => boolean;
export type Vec3 = [number, number, number];

export function voxelRaycast(origin: Vec3, dir: Vec3, maxDist: number, isSolid: Solid): { cell: Vec3; normal: Vec3; dist: number } | null;
export function voxelGround(isSolid: Solid, x: number, z: number, fromY: number, step: number, minY: number, maxScan?: number): number;

export class SpatialHash<Id = unknown> {
  constructor(cell?: number);
  readonly cell: number;
  insert(id: Id, minX: number, minZ: number, maxX: number, maxZ: number): void;
  remove(id: Id): void;
  query(minX: number, minZ: number, maxX: number, maxZ: number): Set<Id>;
  clear(): void;
  readonly size: number;
}

export function seeded(seed: number): () => number;
