/**
 * Leafy crowns. A tree drawn as a smooth ball reads as a toy; drawn as clusters of leaves round a
 * dark core, it reads as a tree. Over the surface of any crown (a district's street trees, a written
 * scene's trees, the garden round a home) cards painted with leaf clusters are scattered, turned
 * mostly outward, so the outline breaks up, light comes through in gaps, and the sun casts dappled
 * shadows. The ball stays inside, darkened, as the shade deep in the crown.
 */
import * as THREE from 'three';

/** Leaf cards per square metre of crown surface, and their size in metres. */
const DENSITY = 2.6;
const CARD = 1.3;
/** No more cards than this for one crown mesh: a district of trees stays a few hundred thousand triangles. */
const MOST_CARDS = 60000;

let atlas: THREE.CanvasTexture | null = null;

/** Seeded, so the same trees grow every time. */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Four clusters of leaves, two by two, painted pale so the crown's own colour tints them. */
function leafAtlas(): THREE.CanvasTexture {
  if (atlas) return atlas;
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const random = seeded(31);
  const cell = size / 2;
  for (let k = 0; k < 4; k++) {
    const ox = (k % 2) * cell;
    const oy = Math.floor(k / 2) * cell;
    const leaves = 120 + Math.floor(random() * 30);
    for (let i = 0; i < leaves; i++) {
      // Clustered round the middle, thinning out to the edge, so a card has no hard outline.
      const a = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * cell * 0.4;
      const x = ox + cell / 2 + Math.cos(a) * r;
      const y = oy + cell / 2 + Math.sin(a) * r;
      const length = cell * (0.065 + random() * 0.035);
      const width = length * (0.42 + random() * 0.12);
      const turn = a + (random() - 0.5) * 1.6;
      const light = 0.72 + random() * 0.28;
      const tint = (v: number) => Math.round(Math.min(255, v * 255));
      g.save();
      g.translate(x, y);
      g.rotate(turn);
      g.beginPath();
      g.moveTo(-length / 2, 0);
      g.quadraticCurveTo(0, -width, length / 2, 0);
      g.quadraticCurveTo(0, width, -length / 2, 0);
      g.closePath();
      g.fillStyle = `rgb(${tint(light * 0.86)}, ${tint(light)}, ${tint(light * 0.7)})`;
      g.fill();
      g.strokeStyle = `rgba(0, 0, 0, 0.18)`;
      g.lineWidth = 0.8;
      g.stroke();
      g.beginPath();
      g.moveTo(-length / 2, 0);
      g.lineTo(length / 2, 0);
      g.strokeStyle = `rgba(255, 255, 255, 0.22)`;
      g.lineWidth = 1;
      g.stroke();
      g.restore();
    }
  }
  atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  return atlas;
}

/**
 * Leaf cards over a crown's surface, in the crown geometry's own space. `scale` is how many metres one
 * unit of that space is (the crown of a unit tree scaled up seven times is 7), so cards are a metre
 * across whatever the geometry's units.
 */
export function leafCards(source: THREE.BufferGeometry, scale: number, seed = 5): THREE.BufferGeometry {
  const random = seeded(seed);
  const geometry = source.index ? source.toNonIndexed() : source;
  const p = geometry.getAttribute('position') as THREE.BufferAttribute;
  const n = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const triangles = Math.floor(p.count / 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const areas = new Float64Array(triangles);
  let total = 0;
  for (let i = 0; i < triangles; i++) {
    a.fromBufferAttribute(p, i * 3);
    b.fromBufferAttribute(p, i * 3 + 1);
    c.fromBufferAttribute(p, i * 3 + 2);
    total += b.sub(a).cross(c.sub(a)).length() / 2;
    areas[i] = total;
  }
  const cards = Math.min(MOST_CARDS, Math.max(12, Math.round(total * scale * scale * DENSITY)));
  const size = CARD / scale;
  const positions = new Float32Array(cards * 4 * 3);
  const normals = new Float32Array(cards * 4 * 3);
  const uvs = new Float32Array(cards * 4 * 2);
  const colors = new Float32Array(cards * 4 * 3);
  const index: number[] = [];
  const at = new THREE.Vector3();
  const out = new THREE.Vector3();
  const facing = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const shade = new THREE.Vector3();
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
  for (let k = 0; k < cards; k++) {
    // A point on the surface, every square metre as likely as the next.
    const pick = random() * total;
    let lo = 0;
    let hi = triangles - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (areas[mid]! < pick) lo = mid + 1;
      else hi = mid;
    }
    a.fromBufferAttribute(p, lo * 3);
    b.fromBufferAttribute(p, lo * 3 + 1);
    c.fromBufferAttribute(p, lo * 3 + 2);
    let u = random();
    let v = random();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    at.copy(a).addScaledVector(b.clone().sub(a), u).addScaledVector(c.clone().sub(a), v);
    if (n) {
      out.fromBufferAttribute(n, lo * 3).multiplyScalar(1 - u - v);
      out.addScaledVector(shade.fromBufferAttribute(n, lo * 3 + 1), u).addScaledVector(shade.fromBufferAttribute(n, lo * 3 + 2), v);
    } else out.copy(b).sub(a).cross(c.clone().sub(a));
    out.normalize();
    // Some cards stand proud of the ball, so its outline is ragged; some sit in it, so it is deep.
    const depth = random() * 0.7 - 0.05;
    at.addScaledVector(out, depth * size);
    facing.set(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(1.5).add(out).normalize();
    side.set(random() - 0.5, random() - 0.5, random() - 0.5).cross(facing);
    if (side.lengthSq() < 1e-8) side.set(1, 0, 0).cross(facing);
    side.normalize();
    up.crossVectors(facing, side).normalize();
    const half = size * (0.38 + random() * 0.24);
    // Shading runs round the crown as a whole, not card by card, so it reads as one soft mass.
    shade.copy(out).multiplyScalar(0.8).addScaledVector(facing, 0.2).normalize();
    // Lower and deeper leaves are in shade; each cluster a little different in hue.
    const light = (0.62 + 0.3 * (out.y * 0.5 + 0.5) + depth * 0.25) * (0.88 + random() * 0.24);
    const hue = (random() - 0.5) * 0.16;
    const cell = Math.floor(random() * 4);
    corners.forEach(([x, y], j) => {
      const o = (k * 4 + j) * 3;
      positions[o] = at.x + (side.x * x + up.x * y) * half;
      positions[o + 1] = at.y + (side.y * x + up.y * y) * half;
      positions[o + 2] = at.z + (side.z * x + up.z * y) * half;
      normals[o] = shade.x;
      normals[o + 1] = shade.y;
      normals[o + 2] = shade.z;
      colors[o] = light * (1 + hue);
      colors[o + 1] = light;
      colors[o + 2] = light * (1 - hue);
      const w = (k * 4 + j) * 2;
      uvs[w] = (cell % 2) * 0.5 + (x * 0.5 + 0.5) * 0.5;
      uvs[w + 1] = Math.floor(cell / 2) * 0.5 + (y * 0.5 + 0.5) * 0.5;
    });
    const q = k * 4;
    // Both faces, each shaded as the crown is there, so a card seen edge-on at the outline, or from
    // behind, still shows its leaves.
    index.push(q, q + 1, q + 2, q, q + 2, q + 3, q, q + 2, q + 1, q, q + 3, q + 2);
  }
  const made = new THREE.BufferGeometry();
  made.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  made.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  made.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  made.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  made.setIndex(index);
  made.computeBoundingSphere();
  made.computeBoundingBox();
  if (geometry !== source) geometry.dispose();
  return made;
}

/** The leaves' material, tinted by the crown's colour. */
export function leafMaterial(tint: THREE.Color): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    name: 'foliage-leaves',
    color: tint.clone().multiplyScalar(1.45),
    map: leafAtlas(),
    alphaTest: 0.42,
    vertexColors: true,
    roughness: 0.78,
    side: THREE.FrontSide,
    shadowSide: THREE.DoubleSide,
  });
  return material;
}

/** How many metres one unit of an instanced crown is, from the instances' own sizes. */
export function instanceScale(mesh: THREE.InstancedMesh): number {
  const m = new THREE.Matrix4();
  const s = new THREE.Vector3();
  let sum = 0;
  const count = Math.min(mesh.count, 64);
  for (let i = 0; i < count; i++) {
    mesh.getMatrixAt(i, m);
    s.setFromMatrixScale(m);
    sum += (s.x + s.y + s.z) / 3;
  }
  return count > 0 ? sum / count : 1;
}

/** The least a crown measures through its thinnest side, in metres. */
const SMALLEST_CROWN = 0.25;

/**
 * Give a crown its leaves: the cards are added inside it, drawn with it and moved with it, and the
 * ball is darkened into the shade between them. Returns the leaves, or null for a crown already done.
 */
export function leafy(crown: THREE.Mesh, seed = 5): THREE.Mesh | null {
  if (crown.userData.leafy) return null;
  crown.userData.leafy = true;
  const many = crown as THREE.InstancedMesh;
  const world = new THREE.Vector3().setFromMatrixScale(crown.matrixWorld);
  const scale = (many.isInstancedMesh ? instanceScale(many) : 1) * ((world.x + world.y + world.z) / 3);
  // A blade or a single leaf is not a crown: a pot plant's nine thin blades once came out as nine trees.
  if (!crown.geometry.boundingBox) crown.geometry.computeBoundingBox();
  const size = crown.geometry.boundingBox!.getSize(new THREE.Vector3());
  if (Math.min(size.x, size.y, size.z) * scale < SMALLEST_CROWN) return null;
  const geometry = leafCards(crown.geometry, Math.max(scale, 1e-3), seed);
  const source = crown.material as THREE.MeshStandardMaterial;
  const material = leafMaterial(source.color ?? new THREE.Color(0x4f6f32));
  let leaves: THREE.Mesh;
  if (many.isInstancedMesh) {
    const instanced = new THREE.InstancedMesh(geometry, material, many.count);
    instanced.instanceMatrix.copy(many.instanceMatrix);
    if (many.instanceColor) instanced.instanceColor = new THREE.InstancedBufferAttribute(many.instanceColor.array.slice(), 3);
    instanced.count = many.count;
    leaves = instanced;
    // A single crown, repeated: its ball shrinks inside the leaves, so the leaves make the outline.
    const shrunk = crown.geometry.clone();
    shrunk.computeBoundingBox();
    const middle = shrunk.boundingBox!.getCenter(new THREE.Vector3());
    shrunk.translate(-middle.x, -middle.y, -middle.z).scale(0.86, 0.86, 0.86).translate(middle.x, middle.y, middle.z);
    // F-260: and every bough of a crown shrinks into itself, or its bare balls would show between the leaves.
    const p = shrunk.getAttribute('position') as THREE.BufferAttribute;
    const n = shrunk.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const least = Math.min(size.x, size.y, size.z);
    if (n) for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) - n.getX(i) * least * 0.09, p.getY(i) - n.getY(i) * least * 0.09, p.getZ(i) - n.getZ(i) * least * 0.09);
    crown.geometry = shrunk;
  } else leaves = new THREE.Mesh(geometry, material);
  leaves.name = `${crown.name || 'crown'}:leaves`;
  leaves.castShadow = true;
  leaves.receiveShadow = true;
  leaves.userData.solid = false;
  leaves.userData.leafy = true;
  leaves.userData.scale = Math.max(scale, 1e-3);
  crown.add(leaves);
  return leaves;
}
