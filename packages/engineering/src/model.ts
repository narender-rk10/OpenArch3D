import { area, type Layout2D } from '@openarch3d/compiler-2d';
import { storeyCount, type BuildingSpec, type BuildingUse } from '@openarch3d/spec';
import { round } from './common.js';

/** One distinct level of the building, and how many storeys it stands for (a typical floor repeats). */
export interface LevelInfo {
  layout: Layout2D;
  levelId: string;
  name: string;
  count: number;
  elevation: number;
  height: number;
  /** Floor area inside the outer walls, one storey. */
  footprint: number;
}

export interface Model {
  spec: BuildingSpec;
  levels: LevelInfo[];
  ground: LevelInfo;
  top: LevelInfo;
  /** Storeys, counting every repeat. */
  floors: number;
  /** Gross floor area of the whole building, m². */
  gfa: number;
  /** The ground floor's footprint, m². */
  footprint: number;
  /** From the ground floor to the top of the highest storey, m. */
  height: number;
  use: BuildingUse;
  siteArea: number;
  regionId: string;
}

/** The compiled plan, read as a building. @deterministic */
export function buildModel(spec: BuildingSpec, layouts: Layout2D[], regionId = 'generic'): Model {
  const levels: LevelInfo[] = layouts
    .map((layout) => ({
      layout,
      levelId: layout.level.levelId,
      name: layout.level.name,
      count: storeyCount(layout.level),
      elevation: layout.level.elevation,
      height: layout.level.height,
      footprint: round(layout.footprint.reduce((sum, polygon) => sum + area(polygon), 0), 4),
    }))
    .sort((a, b) => a.elevation - b.elevation);
  if (levels.length === 0) throw new Error('The plan has no level.');
  const ground = levels[0]!;
  const top = levels[levels.length - 1]!;
  const floors = levels.reduce((sum, level) => sum + level.count, 0);
  const gfa = round(levels.reduce((sum, level) => sum + level.footprint * level.count, 0), 3);
  const height = round(Math.max(...levels.map((l) => l.elevation + l.height * l.count)) - ground.elevation, 3);
  return { spec, levels, ground, top, floors, gfa, footprint: ground.footprint, height, use: spec.building?.use ?? 'residential', siteArea: spec.site.width * spec.site.depth, regionId };
}
