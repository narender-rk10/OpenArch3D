import { compileDistrict } from '@openarch3d/compiler-2d';
import { buildDistrictScene, type DistrictOptions, type SceneGraph, type SceneNode } from '@openarch3d/compiler-3d';
import type { Building, ProjectSpec } from '@openarch3d/spec';

export interface AssembledPart {
  partId: string;
  /** Why a part is left out of the model, such as a building that has no plan yet. */
  missing?: string;
}

export interface AssembledScene {
  scene: SceneGraph;
  /** Every building and the area, and whether each made it into the model. */
  parts: AssembledPart[];
}

/** Moves a building's nodes from its own metres to the project's, by its origin. */
function placeNodes(nodes: readonly SceneNode[], building: Building): SceneNode[] {
  const [east, north] = building.origin;
  const prefix = `building:${building.buildingId}`;
  return nodes.map((node) => ({
    ...node,
    id: `${prefix}/${node.id}`,
    levelId: `${building.buildingId}:${node.levelId}`,
    // glTF axes: +x east, +y up, -z north.
    translation: [node.translation[0] + east, node.translation[1], node.translation[2] - north],
  }));
}

/**
 * F-173: the main integrator's 3D. One model of the whole project: the outer area, if any, with every
 * designed building moved to where it stands on it. Each building's own model comes from `building`,
 * so its furniture and finishes are exactly those of its own 3D; a building it cannot make is left
 * out and said so, rather than failing the whole model.
 * @deterministic when `building` is
 */
export function assembleScene(project: ProjectSpec, building: (b: Building) => SceneGraph | null, opts: DistrictOptions = {}): AssembledScene {
  const nodes: SceneNode[] = [];
  const materials: SceneGraph['materials'] = {};
  const parts: AssembledPart[] = [];

  const plan = project.district ? compileDistrict(project) : null;
  if (plan) {
    // F-261: a park or a square the AI designed stands on ground of its own.
    const laid = (project.design?.parts ?? []).flatMap((p) => (p.kind === 'site' && p.code && !p.fallback && p.partId.startsWith('site-') ? [p.partId.slice(5)] : []));
    const area = buildDistrictScene(plan, project.specId, project.catalog, { ...(laid.length ? { laid } : {}), ...opts });
    nodes.push(...area.nodes.map((node) => ({ ...node, id: `area/${node.id}` })));
    Object.assign(materials, area.materials);
    parts.push({ partId: 'area' });
  }
  for (const b of project.buildings) {
    let made: SceneGraph | null = null;
    let reason = 'it has no plan yet';
    try {
      made = building(b);
    } catch (error) {
      reason = (error as Error).message;
    }
    if (!made) {
      parts.push({ partId: `building:${b.buildingId}`, missing: reason });
      continue;
    }
    nodes.push(...placeNodes(made.nodes, b));
    Object.assign(materials, made.materials);
    parts.push({ partId: `building:${b.buildingId}` });
  }
  return { scene: { specId: project.specId, nodes, materials, layouts: [] }, parts };
}

/** Small, many and only worth seeing up close: they load square by square as the camera nears. */
const DETAIL_MATERIALS = new Set(['sleeper-concrete', 'road-marking', 'foliage', 'bark']);
const isDetail = (node: SceneNode) => node.group === 'furniture' || DETAIL_MATERIALS.has(node.material);

export interface DetailTile {
  /** Column and row, as `i_j`. */
  id: string;
  /** Its middle in glTF metres: x east, z south. */
  center: [number, number];
  /** Half its side, metres. */
  half: number;
  scene: SceneGraph;
}

export interface SplitScene {
  /** Everything but the detail: what loads first, and all that shows from afar. */
  coarse: SceneGraph;
  tiles: DetailTile[];
}

/**
 * F-174: detail levels. The model is split into a coarse part that loads at once, and the small
 * things in their thousands, such as sleepers, road markings, trees and furniture, cut into squares
 * of `tile` metres that a viewer loads only near the camera. Whole triangles go to the square their
 * middle is in, so nothing is reshaped and a square fits exactly beside the next.
 * @deterministic
 */
export function splitDetail(scene: SceneGraph, tile = 200): SplitScene {
  const coarse: SceneNode[] = [];
  const squares = new Map<string, SceneNode[]>();
  for (const node of scene.nodes) {
    if (!isDetail(node)) {
      coarse.push(node);
      continue;
    }
    const { positions, indices } = node.mesh;
    const cos = Math.cos(node.rotationY);
    const sin = Math.sin(node.rotationY);
    const [tx, , tz] = node.translation;
    const parts = new Map<string, number[]>();
    for (let t = 0; t < indices.length; t += 3) {
      let x = 0;
      let z = 0;
      for (let k = 0; k < 3; k++) {
        const v = indices[t + k]! * 3;
        x += positions[v]!;
        z += positions[v + 2]!;
      }
      x /= 3;
      z /= 3;
      // Rotation about +y, then the node's place: where the triangle is in the whole model.
      const wx = tx + x * cos + z * sin;
      const wz = tz - x * sin + z * cos;
      const key = `${Math.floor(wx / tile)}_${Math.floor(wz / tile)}`;
      let list = parts.get(key);
      if (!list) parts.set(key, (list = []));
      list.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
    }
    for (const [key, triangles] of parts) {
      // Each square keeps only the corners its own triangles use.
      const remap = new Map<number, number>();
      const kept: number[] = [];
      const out = triangles.map((i) => {
        let j = remap.get(i);
        if (j === undefined) {
          j = remap.size;
          remap.set(i, j);
          kept.push(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
        }
        return j;
      });
      let list = squares.get(key);
      if (!list) squares.set(key, (list = []));
      list.push({ ...node, id: `${node.id}@${key}`, mesh: { positions: kept, indices: out } });
    }
  }
  const tiles = [...squares.keys()].sort().map((id) => {
    const [i, j] = id.split('_').map(Number) as [number, number];
    const nodes = squares.get(id)!;
    const used = new Set(nodes.map((n) => n.material));
    return {
      id,
      center: [(i + 0.5) * tile, (j + 0.5) * tile] as [number, number],
      half: tile / 2,
      scene: { specId: scene.specId, nodes, materials: Object.fromEntries(Object.entries(scene.materials).filter(([m]) => used.has(m))), layouts: [] },
    };
  });
  return { coarse: { ...scene, nodes: coarse }, tiles };
}
