import type { Material } from '@openarch3d/assets';
import { expandParts, type Recipe, type RecipePart } from '@openarch3d/spec';
import Module from 'manifold-3d';
import type { MeshData } from './scene.js';

const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;
type Solid = InstanceType<typeof Manifold>;

const SEGMENTS = 24;

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

/** One part as a solid, centred on its own origin, then turned and moved. */
function solidOf(part: RecipePart): Solid {
  let solid: Solid;
  if (part.shape === 'box') solid = Manifold.cube(part.size, true);
  else if (part.shape === 'sphere') solid = Manifold.sphere(part.radius, SEGMENTS);
  else if (part.shape === 'cylinder') {
    // Built along z, then laid along x or y.
    solid = Manifold.cylinder(part.length, part.radius, part.radiusEnd ?? part.radius, SEGMENTS, true);
    if (part.axis === 'x') solid = solid.rotate([0, 90, 0]);
    else if (part.axis === 'y') solid = solid.rotate([-90, 0, 0]);
  } else {
    const outline = part.outline.map((p) => [p[0], p[1]] as [number, number]);
    solid = Manifold.extrude(new CrossSection([outline], 'NonZero'), part.length).translate([0, 0, -part.length / 2]);
  }
  if (part.rotate) solid = solid.rotate(part.rotate);
  return solid.translate(part.at);
}

const linear = (hex: string) => {
  const v = parseInt(hex, 16) / 255;
  return Math.round((v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 1e4) / 1e4;
};

/** A recipe finish as a scene material. */
export function recipeMaterial(name: string, finish: Recipe['materials'][string]): Material {
  const hex = finish.color.slice(1);
  return {
    name,
    color: [linear(hex.slice(0, 2)), linear(hex.slice(2, 4)), linear(hex.slice(4, 6))],
    roughness: finish.glass ? 0.05 : (finish.roughness ?? 0.6),
    metalness: finish.metalness ?? 0,
    ...(finish.glass ? { alpha: 0.35 } : {}),
  };
}

/**
 * F-170: build an object from its recipe: one solid per finish, with every cut taken out of every
 * solid but glass, which is what fills an opening. Meshes are in the object's own metres (x across, y along, z up), not yet placed.
 * @deterministic
 */
export function buildRecipe(recipe: Recipe): { finish: string; solid: Solid }[] {
  const parts = expandParts(recipe, true);
  const cuts = parts.filter((p) => p.cut).map(solidOf);
  const cut = cuts.length > 0 ? Manifold.union(cuts) : null;
  const byFinish = new Map<string, Solid[]>();
  for (const part of parts) {
    if (part.cut) continue;
    const list = byFinish.get(part.material) ?? [];
    list.push(solidOf(part));
    byFinish.set(part.material, list);
  }
  return [...byFinish.keys()].sort().flatMap((finish) => {
    let solid = Manifold.union(byFinish.get(finish)!);
    if (cut && !recipe.materials[finish]?.glass) solid = solid.subtract(cut);
    return solid.isEmpty() ? [] : [{ finish, solid }];
  });
}

/** A built solid placed in the district: turned by `heading` and set at `position` and `elevation`, in glTF axes. */
export function placedMesh(solid: Solid, position: readonly [number, number], heading: number, elevation: number): MeshData {
  const placed = solid.rotate([0, 0, (heading * 180) / Math.PI]).translate([position[0], position[1], elevation]);
  const mesh = placed.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const positions: number[] = [];
  for (let i = 0; i < vertProperties.length; i += numProp) positions.push(snap(vertProperties[i]!), snap(vertProperties[i + 2]!), snap(-vertProperties[i + 1]!));
  return { positions, indices: Array.from(triVerts) };
}
