/**
 * F-190: the same home in another interior style, at one click, as a designer shows a buyer. Each
 * style is a palette over the materials a home is built and furnished with, by name: the walls'
 * paint, the floor, the woods, the fabrics, the metal and the stone. A surface drawn from a photo
 * keeps its grain, tinted toward the style; a plain one takes the style's colour. Nothing is saved:
 * "as designed" gives every surface back exactly as it was.
 */
import * as THREE from 'three';

export type InteriorStyle = 'designed' | 'modern' | 'scandinavian' | 'luxury';
export const STYLES: readonly { id: InteriorStyle; label: string }[] = [
  { id: 'designed', label: 'As designed' },
  { id: 'modern', label: 'Modern' },
  { id: 'scandinavian', label: 'Scandinavian' },
  { id: 'luxury', label: 'Warm luxury' },
];

/** A surface in a style: its colour (sRGB, 0 to 1), and how rough and how metal it is, if that changes. */
interface Finish {
  color: [number, number, number];
  roughness?: number;
  metalness?: number;
}

/** What each material is designed as, so a style knows how far to move it. sRGB, as the plan stores it. */
export const DESIGNED: Record<string, [number, number, number]> = {
  'paint-white': [0.96, 0.95, 0.93],
  'oak-floor': [0.72, 0.56, 0.38],
  'porcelain-tile': [0.78, 0.77, 0.74],
  'door-frame': [0.36, 0.25, 0.16],
  'furn-oak': [0.62, 0.45, 0.28],
  'furn-walnut': [0.33, 0.22, 0.15],
  'furn-fabric': [0.42, 0.47, 0.5],
  'furn-cushion': [0.72, 0.56, 0.38],
  'furn-throw': [0.36, 0.45, 0.52],
  'furn-linen': [0.93, 0.92, 0.89],
  'furn-rug': [0.66, 0.6, 0.52],
  'furn-rug-edge': [0.3, 0.33, 0.38],
  'furn-metal': [0.72, 0.73, 0.75],
  'furn-stone': [0.2, 0.21, 0.23],
  'furn-shade': [0.96, 0.91, 0.8],
  'furn-black': [0.07, 0.07, 0.08],
};

export const PALETTES: Record<Exclude<InteriorStyle, 'designed'>, Record<string, Finish>> = {
  // Crisp and cool: pale grey oak, charcoal fabric, black metal, white quartz.
  modern: {
    'paint-white': { color: [0.93, 0.93, 0.92] },
    'oak-floor': { color: [0.64, 0.6, 0.55] },
    'porcelain-tile': { color: [0.6, 0.6, 0.59], roughness: 0.35 },
    'door-frame': { color: [0.16, 0.16, 0.17] },
    'furn-oak': { color: [0.56, 0.52, 0.47] },
    'furn-walnut': { color: [0.2, 0.2, 0.21] },
    'furn-fabric': { color: [0.29, 0.3, 0.32] },
    'furn-cushion': { color: [0.78, 0.78, 0.77] },
    'furn-throw': { color: [0.16, 0.17, 0.19] },
    'furn-rug': { color: [0.56, 0.56, 0.55] },
    'furn-rug-edge': { color: [0.2, 0.2, 0.21] },
    'furn-metal': { color: [0.1, 0.1, 0.11], roughness: 0.45, metalness: 0.6 },
    'furn-stone': { color: [0.88, 0.88, 0.87], roughness: 0.25 },
    'furn-shade': { color: [0.95, 0.95, 0.94] },
  },
  // Light and airy: pale oak, oatmeal and sage, white metal.
  scandinavian: {
    'paint-white': { color: [0.97, 0.96, 0.94] },
    'oak-floor': { color: [0.88, 0.78, 0.64] },
    'porcelain-tile': { color: [0.9, 0.89, 0.86] },
    'door-frame': { color: [0.85, 0.75, 0.6] },
    'furn-oak': { color: [0.85, 0.74, 0.59] },
    'furn-walnut': { color: [0.78, 0.66, 0.5] },
    'furn-fabric': { color: [0.8, 0.78, 0.73] },
    'furn-cushion': { color: [0.6, 0.69, 0.64] },
    'furn-throw': { color: [0.86, 0.81, 0.71] },
    'furn-rug': { color: [0.9, 0.88, 0.83] },
    'furn-rug-edge': { color: [0.7, 0.66, 0.6] },
    'furn-metal': { color: [0.9, 0.9, 0.88], roughness: 0.6, metalness: 0.2 },
    'furn-stone': { color: [0.93, 0.92, 0.89], roughness: 0.45 },
    'furn-shade': { color: [0.97, 0.95, 0.9] },
  },
  // Rich and warm: greige walls, dark-stained floor, green velvet, brass and marble.
  luxury: {
    'paint-white': { color: [0.86, 0.8, 0.72] },
    'oak-floor': { color: [0.44, 0.3, 0.19], roughness: 0.4 },
    'porcelain-tile': { color: [0.84, 0.81, 0.76], roughness: 0.22 },
    'door-frame': { color: [0.3, 0.2, 0.12] },
    'furn-oak': { color: [0.38, 0.24, 0.15] },
    'furn-walnut': { color: [0.26, 0.16, 0.1] },
    'furn-fabric': { color: [0.2, 0.3, 0.25], roughness: 0.95 },
    'furn-cushion': { color: [0.74, 0.53, 0.3] },
    'furn-throw': { color: [0.55, 0.22, 0.16] },
    'furn-linen': { color: [0.92, 0.88, 0.8] },
    'furn-rug': { color: [0.55, 0.42, 0.32] },
    'furn-rug-edge': { color: [0.3, 0.2, 0.14] },
    'furn-metal': { color: [0.83, 0.66, 0.36], roughness: 0.3, metalness: 1 },
    'furn-stone': { color: [0.92, 0.9, 0.86], roughness: 0.18 },
    'furn-shade': { color: [0.95, 0.86, 0.68] },
    'furn-black': { color: [0.12, 0.1, 0.09] },
  },
};

/** How far a photo's grain may be brightened before it looks washed out. */
const MOST_LIGHTER = 1.6;

const linear = (rgb: [number, number, number]) => new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);

type Kept = { color: THREE.Color; roughness: number; metalness: number };

/**
 * Restyles materials, and remembers each one as it was so it can be given back. Materials are matched
 * by name; a material the style does not name is left alone.
 */
export function createStyler() {
  const kept = new Map<THREE.MeshStandardMaterial, Kept>();
  let current: InteriorStyle = 'designed';

  const restyle = (material: THREE.MeshStandardMaterial) => {
    const name = material.name;
    const designed = DESIGNED[name];
    const was = kept.get(material);
    if (was) {
      material.color.copy(was.color);
      material.roughness = was.roughness;
      material.metalness = was.metalness;
    }
    if (current === 'designed') return;
    const finish = PALETTES[current][name];
    if (!finish || !designed || !material.color) return;
    if (!was) kept.set(material, { color: material.color.clone(), roughness: material.roughness, metalness: material.metalness });
    // Moved by the same share as the style moves the designed colour, so a photo's grain stays.
    const from = linear(designed);
    const to = linear(finish.color);
    const shares = [to.r / Math.max(from.r, 1e-4), to.g / Math.max(from.g, 1e-4), to.b / Math.max(from.b, 1e-4)] as const;
    // Past the limit, every share is eased by the same power: what brightens still brightens, the
    // most only as far as the limit, and the change of hue survives.
    const most = Math.max(...shares);
    const ease = most > MOST_LIGHTER ? Math.log(MOST_LIGHTER) / Math.log(most) : 1;
    material.color.setRGB(material.color.r * shares[0] ** ease, material.color.g * shares[1] ** ease, material.color.b * shares[2] ** ease);
    if (finish.roughness !== undefined) material.roughness = finish.roughness;
    if (finish.metalness !== undefined) material.metalness = finish.metalness;
  };

  return {
    current: () => current,
    /** Put `style` on every material under `root` (or several roots), and back to as designed first. */
    apply(style: InteriorStyle, ...roots: (THREE.Object3D | null | undefined)[]) {
      current = style;
      const seen = new Set<THREE.Material>();
      for (const root of roots) {
        root?.traverse((object) => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if (seen.has(material) || !(material as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
            seen.add(material);
            restyle(material as THREE.MeshStandardMaterial);
          }
        });
      }
      // A material put by while clay is on is restyled too, when it is not in the scene.
      for (const material of kept.keys()) if (!seen.has(material)) restyle(material);
    },
    /** Materials only reachable from outside the scene, such as those clay has put by. */
    include(materials: Iterable<THREE.Material>) {
      for (const material of materials) if ((material as THREE.MeshStandardMaterial).isMeshStandardMaterial && !kept.has(material as THREE.MeshStandardMaterial)) restyle(material as THREE.MeshStandardMaterial);
    },
  };
}
