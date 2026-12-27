import { SpecError, type RoomType } from '@openarch3d/spec';
import CATALOG from './data/catalog.json' with { type: 'json' };
import FINISHES from './data/finishes.json' with { type: 'json' };
import SURFACE_LIST from './data/surfaces.json' with { type: 'json' };

export * from './regions.js';
export * from './places.js';

export interface CatalogItem {
  id: string;
  kind: 'furniture' | 'material' | 'fixture' | 'light';
  tags: string[];
  /** Metres. `w` runs along the wall an item backs onto, `d` away from it. */
  dims: { w: number; h: number; d: number };
  glbUrl?: string;
  thumbUrl: string;
  price?: { amount: number; currency: string };
}

export interface CatalogQuery {
  tags?: string[];
  roomType?: RoomType;
}

/** Local files, S3 or an external API can all sit behind this one interface. */
export interface CatalogBackend {
  resolve(id: string): Promise<CatalogItem | undefined>;
  search(query: CatalogQuery): Promise<CatalogItem[]>;
}

const LOCAL_ITEMS: CatalogItem[] = (CATALOG as Omit<CatalogItem, 'thumbUrl'>[]).map((item) => ({
  ...item,
  thumbUrl: `catalog://thumbs/${item.id}.png`,
}));

const byId = (a: CatalogItem, b: CatalogItem) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function matches(item: CatalogItem, query: CatalogQuery): boolean {
  if (query.tags && !query.tags.every((tag) => item.tags.includes(tag))) return false;
  if (query.roomType && !item.tags.includes(query.roomType)) return false;
  return true;
}

export const localBackend: CatalogBackend = {
  async resolve(id) {
    return LOCAL_ITEMS.find((item) => item.id === id);
  },
  async search(query) {
    return LOCAL_ITEMS.filter((item) => matches(item, query)).sort(byId);
  },
};

let backend = localBackend;

export function setCatalogBackend(next: CatalogBackend): void {
  backend = next;
}

/** @throws SpecError ASSET_NOT_FOUND */
export async function resolve(id: string): Promise<CatalogItem> {
  const item = await backend.resolve(id);
  if (!item) throw new SpecError('ASSET_NOT_FOUND', `No catalog item "${id}".`, { hint: 'Search the catalog for a valid id.' });
  return item;
}

export function search(query: CatalogQuery): Promise<CatalogItem[]> {
  return backend.search(query);
}

/** The built-in catalog, for compilers that must stay synchronous and offline. */
export function localItem(id: string): CatalogItem {
  const item = LOCAL_ITEMS.find((candidate) => candidate.id === id);
  if (!item) throw new SpecError('ASSET_NOT_FOUND', `No catalog item "${id}".`, { hint: 'Search the catalog for a valid id.' });
  return item;
}

export interface Material {
  name: string;
  color: readonly [number, number, number];
  roughness: number;
  metalness: number;
  alpha?: number;
}

/** F-274: what the Paint tool covers walls, floors and doors with, besides plain colours. */
export interface PaintSurface {
  id: string;
  name: string;
  group: 'wood' | 'tile' | 'stone' | 'brick' | 'plaster' | 'fabric';
  /** Its scanned set, and how many metres one copy of it covers. */
  set: string;
  size: number;
  color: number[];
  hex: string;
  roughness: number;
}
export const PAINT_SURFACES = SURFACE_LIST as PaintSurface[];
const SURFACE_BY_ID = new Map(PAINT_SURFACES.map((s) => [s.id, s]));
export const paintSurface = (id: string): PaintSurface | undefined => SURFACE_BY_ID.get(id);
/** Whether something can be painted with this: a colour written paint-#rrggbb, or a surface of the catalogue. */
export const isPaint = (id: string): boolean => /^paint-#[0-9a-f]{6}$/i.test(id) || SURFACE_BY_ID.has(id);

/** @throws SpecError ASSET_NOT_FOUND */
export function materialFor(id: string): Material {
  // A chosen wall colour, written paint-#rrggbb. Materials hold linear colour, as glTF does.
  const paint = /^paint-#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(id);
  if (paint) {
    const linear = (hex: string) => {
      const value = parseInt(hex, 16) / 255;
      return Math.round((value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) * 1e4) / 1e4;
    };
    return { name: `Paint ${id.slice(6).toLowerCase()}`, color: [linear(paint[1]!), linear(paint[2]!), linear(paint[3]!)], roughness: 0.9, metalness: 0 };
  }
  const material = (FINISHES.materials as Record<string, { name: string; color: number[]; roughness: number; metalness: number; alpha?: number }>)[id];
  const surface = material ? undefined : SURFACE_BY_ID.get(id);
  if (surface) return { name: surface.name, color: [surface.color[0]!, surface.color[1]!, surface.color[2]!], roughness: surface.roughness, metalness: 0 };
  if (!material) throw new SpecError('ASSET_NOT_FOUND', `No material "${id}".`, { hint: 'Use a material id from the catalog.' });
  const [r = 0, g = 0, b = 0] = material.color;
  return { ...material, color: [r, g, b] };
}

export type RoomDefaults = typeof FINISHES.default;

/** Default finishes and service points for a room type. Data, so it can change without code. */
export function roomDefaults(type: RoomType): RoomDefaults {
  const specific = (FINISHES.byRoomType as Record<string, Partial<RoomDefaults>>)[type];
  return { ...FINISHES.default, ...specific };
}

/** The materials a user can pick between for each surface. */
export const SWATCHES = {
  floor: ['oak-floor', 'porcelain-tile', 'carpet-tile', 'concrete-sealed'],
  ceiling: ['paint-white', 'paint-moisture'],
} as const;

/** A room's finishes: the room type's defaults, then any choices stored in the spec. */
export function finishesFor(type: RoomType, overrides?: { floor?: string | undefined; ceiling?: string | undefined }): RoomDefaults {
  const defaults = roomDefaults(type);
  return { ...defaults, floor: overrides?.floor ?? defaults.floor, ceiling: overrides?.ceiling ?? defaults.ceiling };
}

const FURNISHING: Partial<Record<RoomType, string[]>> = {
  living: ['sofa.modern-3seat', 'rug.medium', 'light.pendant'],
  bedroom: ['bed.double', 'wardrobe.two-door', 'light.pendant'],
  kitchen: ['counter.kitchen-run', 'light.pendant'],
  bathroom: ['vanity.basin', 'wc.floor'],
  dining: ['table.dining-4', 'light.pendant'],
  study: ['desk.standard', 'shelf.storage'],
  office: ['desk.standard', 'shelf.storage'],
  meeting: ['table.meeting-6'],
  reception: ['desk.reception'],
  storage: ['shelf.storage'],
};

/** What a room gets when the caller names no specific items. */
export function defaultFurnishing(type: RoomType): string[] {
  return FURNISHING[type] ?? [];
}
