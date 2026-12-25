/**
 * F-262: the services in the walkthrough as the Services page's model shows them: the building steps back to
 * see-through walls with their edges, the furniture goes, the light is plain, and the pipes, cables and devices
 * stand inside it as solids. On foot the walls are solid and only the room's own services are drawn on them: the
 * next room's are not seen through the wall. It is a scene of its own, seen by the walkthrough's camera, so the finished home is untouched.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { gltfNameOf } from './names.js';

/** The Services model's own colours and see-through strengths, in `apps/studio/web/src/model-view.tsx`. */
const TONES = { wall: ['#ece6da', 0.09], slab: ['#bdb6aa', 0.16], door: ['#8d6a4c', 0.14], frame: ['#33383d', 0.2], glass: ['#8fbcd6', 0.14], ceiling: ['#f3efe7', 0] } as const;
const FLOORS: Record<string, string> = { bathroom: '#c3d2d6', kitchen: '#d6d3cb', laundry: '#c3d2d6', corridor: '#d9d0c0', entry: '#d9d0c0', stair: '#cfc8bb' };
const TIMBER = '#cdb594';
const FLOOR_OPACITY = 0.22;
const EDGE_OPACITY = 0.28;
const PAGE = { light: { paper: '#eceae5', ink: '#2a2723' }, dark: { paper: '#24211d', ink: '#0e0d0b' } } as const;

/** What stays of the building, by the start of a piece's name. The rest is furniture, trim and garden. */
const SHELL: [string, keyof typeof TONES | 'floor'][] = [['wall:', 'wall'], ['ceiling:', 'ceiling'], ['floor:', 'floor'], ['door:', 'door'], ['frame:', 'frame'], ['window:', 'glass'], ['stair:', 'slab'], ['balcony:', 'slab'], ['guard:', 'frame']];
const kindOf = (name: string) => SHELL.find(([start]) => name.startsWith(gltfNameOf(start)))?.[1];

export interface ServicesLook {
  /** The services to draw. */
  show(services: THREE.Object3D): void;
  /** Solid walls and a ceiling, for someone standing in a room, or a see-through building. */
  solid(on: boolean): void;
  render(camera: THREE.Camera): void;
  /** One storey's walls, or every storey's. */
  level(index: number | null): void;
  dispose(): void;
}

export function createServicesLook(renderer: THREE.WebGLRenderer, root: THREE.Object3D, levels: readonly { elevation: number; rooms: readonly { roomId: string; type: string }[] }[], dark = false): ServicesLook {
  const page = PAGE[dark ? 'dark' : 'light'];
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(page.paper);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.45;
  const sun = new THREE.DirectionalLight('#fff6ea', 1.75);
  sun.position.set(30, 60, 40);
  const sky = new THREE.HemisphereLight('#ffffff', '#b8b0a2', 0.85);
  scene.add(sky, sun);
  // What a room's walls carry is drawn after the walls, over them: it is inside the plaster.
  const front = new THREE.Scene();
  front.environment = environment.texture;
  front.environmentIntensity = 0.45;
  front.add(sky.clone(), sun.clone());
  let walls = false;
  let services: THREE.Object3D | null = null;

  const made = new Map<string, THREE.MeshStandardMaterial>();
  const seen = new Map<THREE.MeshStandardMaterial, number>();
  const paint = (m: THREE.MeshStandardMaterial) => {
    const opacity = walls && m.color.getHexString() !== glass ? 1 : seen.get(m)!;
    m.opacity = opacity;
    m.visible = opacity > 0;
    m.transparent = opacity < 1;
    m.depthWrite = opacity === 1;
    m.needsUpdate = true;
  };
  const glass = new THREE.Color(TONES.glass[0]).getHexString();
  const ghost = (color: string, opacity: number) => {
    const key = `${color}|${opacity}`;
    let m = made.get(key);
    if (!m) {
      made.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })));
      seen.set(m, opacity);
      paint(m);
    }
    return m;
  };
  const ink = new THREE.LineBasicMaterial({ color: page.ink, transparent: true, opacity: EDGE_OPACITY });
  const types = new Map(levels.flatMap((l) => l.rooms.map((r) => [gltfNameOf(`floor:${r.roomId}`), r.type] as const)));

  // Which storey each piece is on: the highest floor at or below its middle.
  const storeys: THREE.Mesh[][] = levels.map(() => []);
  const box = new THREE.Box3();
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const kind = kindOf(mesh.name);
    if (!kind) return;
    const middle = box.setFromObject(mesh).getCenter(new THREE.Vector3()).y;
    let at = 0;
    levels.forEach((l, i) => {
      if (l.elevation <= middle + 0.3 && l.elevation >= levels[at]!.elevation) at = i;
    });
    storeys[at]?.push(mesh);
  });

  // A storey's walls are made when first seen: a tower has many.
  const groups: (THREE.Group | null)[] = levels.map(() => null);
  const edges: THREE.BufferGeometry[] = [];
  const doors: { copy: THREE.Mesh; of: THREE.Mesh }[] = [];
  const storey = (i: number) => {
    let group = groups[i];
    if (group) return group;
    groups[i] = group = new THREE.Group();
    for (const mesh of storeys[i]!) {
      const kind = kindOf(mesh.name)!;
      const copy = new THREE.Mesh(mesh.geometry, kind === 'floor' ? ghost(FLOORS[types.get(mesh.name) ?? ''] ?? TIMBER, FLOOR_OPACITY) : ghost(TONES[kind][0], TONES[kind][1]));
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(mesh.matrixWorld);
      if (kind !== 'ceiling') {
        const lines = new THREE.EdgesGeometry(mesh.geometry, 25);
        edges.push(lines);
        copy.add(new THREE.LineSegments(lines, ink));
      }
      group.add(copy);
      if (kind === 'door') doors.push({ copy, of: mesh });
    }
    scene.add(group);
    return group;
  };

  const place = () => {
    if (services) (walls ? front : scene).add(services);
  };

  return {
    show(drawn) {
      services?.removeFromParent();
      services = drawn;
      place();
    },
    solid(on) {
      if (on === walls) return;
      walls = on;
      for (const m of made.values()) paint(m);
      place();
    },
    level(index) {
      levels.forEach((_, i) => {
        const on = index === null || index === i;
        if (on) storey(i).visible = true;
        else if (groups[i]) groups[i]!.visible = false;
      });
    },
    render(camera) {
      // The doors open as the walker comes to them.
      for (const { copy, of } of doors) {
        of.updateWorldMatrix(true, false);
        copy.matrix.copy(of.matrixWorld);
        copy.matrixWorldNeedsUpdate = true;
      }
      const exposure = renderer.toneMappingExposure;
      renderer.toneMappingExposure = 1;
      renderer.render(scene, camera);
      if (walls) {
        renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(front, camera);
        renderer.autoClear = true;
      }
      renderer.toneMappingExposure = exposure;
    },
    dispose() {
      for (const g of edges) g.dispose();
      for (const m of made.values()) m.dispose();
      ink.dispose();
      environment.dispose();
    },
  };
}
