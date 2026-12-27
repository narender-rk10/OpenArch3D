/**
 * F-235: the building in 3D, to edit. Walls, doors, windows and rooms are picked where they stand; a picked
 * wall or opening is dragged, and the tools add doors, windows and walls on the model itself. The page owns the
 * plan and saves each change; this draws it and says what was asked for.
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildServices, type ServicesShow, type ServicesView } from '@openarch3d/services/three';
import { alongWall, drawnSize, slabGeometry, snapDraw, toScene, wallAxes, wallFrame, wallGeometry, wallLength, type DrawPoint, type ModelLevel, type ModelOpening, type ModelWall, type Point, type Selection } from './model-geometry.js';

import { reportScene, type PlacedMarks } from './report-scene.js';
import { servicesLayer, type ServicesEditing } from './model-services.js';
import { fitAt, planOf, sizeOf, type HomeFurniture, type PlacedPiece, type Placing, type Spot } from './furniture-fit.js';
import { furnitureModel } from './furniture-models.js';
import { coatMaterial, keyOf, wallAt, wallSheet, type Coat, type PaintTarget } from './paint-areas.js';

export type Tool = 'select' | 'door' | 'window' | 'wall' | 'measure' | 'paint';
export type Look = 'shaded' | 'white' | 'xray' | 'lines';
export type Section = { axis: 'height' | 'east' | 'north'; at: number } | null;

export interface ModelViewProps {
  levels: ModelLevel[];
  levelIndex: number;
  /** Show this floor alone; otherwise the floors under it too. */
  alone: boolean;
  selection: Selection;
  tool: Tool;
  /** The points of the wall being drawn. */
  draft: readonly Point[];
  look: Look;
  section: Section;
  labels: boolean;
  services: { view: ServicesView; show: ServicesShow } | null;
  /** F-237: the Services page: its pipes, ducts, cables and devices are what is picked and moved, not the building. */
  editing?: ServicesEditing;
  /** F-245: a report's devices, to look at; the building is then not picked or changed. */
  placed?: PlacedMarks;
  /** F-269: what stands in the rooms, and the piece in hand, which goes where the model is next clicked or let go over. */
  furniture?: HomeFurniture | null;
  placing?: Placing | null;
  onPlace?: (spot: Spot) => void;
  onMoveObject?: (objectId: string, spot: Spot) => Promise<unknown>;
  /** F-274: what walls, floors, doors and windows are painted with, and what a click with the brush covers. */
  coat?: Coat;
  brush?: { areas: (levelIndex: number, at: PaintTarget) => PaintTarget[]; onPaint: (levelIndex: number, at: PaintTarget) => void };
  onSelect: (selection: Selection, levelIndex: number) => void;
  onAddOpening: (wallId: string, kind: 'door' | 'window', offset: number) => void;
  onDraw: (point: DrawPoint) => void;
  /** Resolve once the change is saved or refused; the model then shows the plan as it is. */
  onMoveWall: (wallId: string, by: number) => Promise<unknown>;
  onMoveOpening: (openingId: string, offset: number) => Promise<unknown>;
}

const SNAP = 0.05;
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
const NEW_WIDTH = { door: 0.9, window: 1.2 };
const COLOURS = { exterior: '#e6dfd2', interior: '#f3efe7', slab: '#bdb6aa', door: '#8d6a4c', frame: '#33383d', glass: '#8fbcd6' };
const FLOOR: Record<string, string> = { bathroom: '#c3d2d6', kitchen: '#d6d3cb', laundry: '#c3d2d6', corridor: '#d9d0c0', entry: '#d9d0c0', stair: '#cfc8bb' };
const TIMBER = '#cdb594';
/** The tools stand over the foot of the view, so the middle of the picture is a little higher. */
const LIFT = 34;

interface Api {
  look(from: 'home' | 'top' | 'south' | 'north' | 'east' | 'west'): void;
  ortho(on: boolean): void;
  zoom(): void;
  update(): void;
}

export default function ModelView(props: ModelViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const cube = useRef<HTMLDivElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const engine = useRef<Api | null>(null);
  const live = useRef(props);
  live.current = props;
  const [failed, setFailed] = useState(false);
  const [ortho, setOrtho] = useState(false);
  const { levels, levelIndex, alone, selection, tool, draft, look, section, labels, services, editing, placed, furniture, placing, coat } = props;

  // The renderer, camera and pointer live as long as the view; the plan is drawn again when it changes.
  const rebuild = useRef<(() => void) | null>(null);
  const restyle = useRef<(() => void) | null>(null);
  const refurnish = useRef<(() => void) | null>(null);
  const recoat = useRef<(() => void) | null>(null);
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // The sun stands still, so its shadows are drawn again only when the model changes.
    renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = THREE.NeutralToneMapping;
    el.append(renderer.domElement);
    const canvas = renderer.domElement;

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, 0.04);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.45;
    const sky = new THREE.HemisphereLight('#ffffff', '#b8b0a2', 0.85);
    const sun = new THREE.DirectionalLight('#fff6ea', 1.75);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    scene.add(sky, sun, sun.target);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.16 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const perspective = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
    const flat = new THREE.OrthographicCamera(-10, 10, 10, -10, -200, 500);
    let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspective;
    const controls: OrbitControls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.95;
    let dirty = true;
    const redraw = () => {
      dirty = true;
    };
    controls.addEventListener('change', redraw);

    const css = (name: string, fallback: string) => new THREE.Color(getComputedStyle(el).getPropertyValue(name).trim() || fallback);
    const standard = (color: string, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...more });
    const mats = {
      exterior: standard(COLOURS.exterior),
      interior: standard(COLOURS.interior),
      slab: standard(COLOURS.slab),
      door: standard(COLOURS.door, { roughness: 0.6 }),
      frame: standard(COLOURS.frame, { roughness: 0.5 }),
      glass: standard(COLOURS.glass, { transparent: true, opacity: 0.35, roughness: 0.1, depthWrite: false }),
    };
    const floors = new Map<string, THREE.MeshStandardMaterial>();
    const floorMat = (type: string) => {
      const colour = FLOOR[type] ?? TIMBER;
      let m = floors.get(colour);
      if (!m) floors.set(colour, (m = standard(colour)));
      return m;
    };
    const edgeMat = new THREE.LineBasicMaterial({ transparent: true });
    // Seen only where a section cuts a solid open: its inside, in one flat tone, reads as the cut face.
    const cutMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
    const pickedMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const hoverMat = pickedMat.clone();
    hoverMat.opacity = 0.16;
    const pickedEdge = new THREE.LineBasicMaterial({ depthTest: false });
    const ghostMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false });
    const measureMat = new THREE.LineBasicMaterial({ depthTest: false });
    const invisible = new THREE.MeshBasicMaterial({ visible: false });

    interface Part {
      kind: 'wall' | 'opening' | 'room' | 'object';
      id: string;
      level: number;
      object: THREE.Object3D;
      /** What the pointer hits, and what is tinted when it is picked. */
      body: THREE.Mesh;
    }
    let parts: Part[] = [];
    let stories: THREE.Group[] = [];
    let cuts: THREE.Object3D[] = [];
    let built = new THREE.Group();
    let drawnServices: ReturnType<typeof buildServices> | null = null;
    let report: ReturnType<typeof reportScene> | null = null;
    const bounds = new THREE.Box3();
    const overlay = new THREE.Group();
    const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), ghostMat);
    ghost.visible = false;
    const measured: THREE.Vector3[] = [];
    const measureLine = new THREE.Line(new THREE.BufferGeometry(), measureMat);
    measureLine.renderOrder = 30;
    measureLine.visible = false;
    const sketched = new THREE.Group();
    // F-269: the furniture, a group to a floor. Kept out of the building's own group: moving a chair redraws no walls.
    let rooms: THREE.Group[] = [];
    const held = new THREE.Group();
    let heldSpot: Spot | null = null;
    let heldSrc = '';
    const plainMat = standard('#ffffff');
    const fixedMat = standard('#e9e5dc');
    scene.add(held);
    scene.add(built, overlay, ghost, measureLine, sketched);

    const clear = (group: THREE.Object3D) => {
      group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      group.removeFromParent();
    };
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 25), edgeMat);
      edges.raycast = () => undefined;
      mesh.add(edges);
      const cut = new THREE.Mesh(geometry, cutMat);
      cut.raycast = () => undefined;
      cut.visible = false;
      cuts.push(cut);
      mesh.add(cut);
      parent.add(mesh);
      return mesh;
    };
    const box = (size: [number, number, number], at: [number, number, number], material: THREE.Material, parent: THREE.Object3D) => {
      const geometry = new THREE.BoxGeometry(...size).translate(...at);
      const mesh = new THREE.Mesh(geometry, material);
      if (material !== mats.glass) {
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), edgeMat);
        edges.raycast = () => undefined;
        mesh.add(edges);
      }
      mesh.castShadow = material !== mats.glass;
      mesh.raycast = () => undefined;
      parent.add(mesh);
      return mesh;
    };
    /** A door's or window's joinery, in its wall's frame. */
    const joinery = (o: ModelOpening, wall: ModelWall, parent: THREE.Object3D) => {
      const group = new THREE.Group();
      parent.add(group);
      const f = 0.05;
      const deep = Math.min(wall.thickness, 0.12);
      const mid = o.offset + o.width / 2;
      const sill = o.kind === 'door' ? 0 : o.sill;
      const material = o.kind === 'door' ? mats.door : mats.frame;
      box([f, o.height, deep], [o.offset + f / 2, sill + o.height / 2, 0], material, group);
      box([f, o.height, deep], [o.offset + o.width - f / 2, sill + o.height / 2, 0], material, group);
      box([o.width - 2 * f, f, deep], [mid, sill + o.height - f / 2, 0], material, group);
      if (o.kind === 'window') {
        box([o.width - 2 * f, f, deep], [mid, sill + f / 2, 0], material, group);
        if (o.width > 0.8) box([f * 0.8, o.height - 2 * f, deep * 0.7], [mid, sill + o.height / 2, 0], material, group);
        box([o.width - 2 * f, o.height - 2 * f, 0.012], [mid, sill + o.height / 2, 0], mats.glass, group);
      } else {
        box([o.width - 2 * f, o.height - f, 0.04], [mid, (o.height - f) / 2, 0], mats.door, group);
        const left = !o.swing || o.swing.endsWith('left');
        box([0.12, 0.025, 0.13], [left ? o.offset + o.width - 0.16 : o.offset + 0.16, 1.02, 0], mats.frame, group);
      }
      const body = new THREE.Mesh(new THREE.BoxGeometry(o.width, o.height, wall.thickness + 0.06).translate(mid, sill + o.height / 2, 0), invisible);
      group.add(body);
      return { group, body };
    };

    /** The floors on show: what the camera frames and a section cuts through. */
    const seen = () => {
      const box = new THREE.Box3();
      const p = live.current;
      stories.forEach((story, i) => {
        if (p.alone ? i === p.levelIndex : i <= p.levelIndex) box.expandByObject(story);
      });
      return box.isEmpty() ? bounds.clone() : box;
    };
    let framed = 0;
    const distanceFor = (aspect: number) => {
      const radius = seen().getSize(new THREE.Vector3()).length() / 2;
      const tall = Math.tan((perspective.fov * Math.PI) / 360);
      return (radius / Math.min(tall, tall * aspect)) * 0.98;
    };
    let glide: { from: THREE.Vector3; to: THREE.Vector3; target: THREE.Vector3; start: THREE.Vector3; t: number } | null = null;
    const aim = (direction: THREE.Vector3, animate: boolean) => {
      const target = seen().getCenter(new THREE.Vector3());
      const to = target.clone().addScaledVector(direction.normalize(), distanceFor(Math.max(0.2, el.clientWidth / Math.max(1, el.clientHeight))));
      if (animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) glide = { from: camera.position.clone(), to, target, start: controls.target.clone(), t: 0 };
      else {
        camera.position.copy(to);
        controls.target.copy(target);
      }
      flat.zoom = 1;
      frameFlat();
      redraw();
    };
    const HOME = new THREE.Vector3(0.62, 0.78, 0.86);
    /** Bring something into view from where the camera already looks. */
    const bring = (box: THREE.Box3 | null, least: number) => {
      if (!box || box.isEmpty()) return;
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const tall = Math.tan((perspective.fov * Math.PI) / 360) * Math.min(1, perspective.aspect);
      const far = Math.max(least, sphere.radius) / tall;
      const to = sphere.center.clone().addScaledVector(camera.position.clone().sub(controls.target).normalize(), far);
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        camera.position.copy(to);
        controls.target.copy(sphere.center);
      } else glide = { from: camera.position.clone(), to, target: sphere.center.clone(), start: controls.target.clone(), t: 0 };
      flat.zoom = distanceFor(perspective.aspect) / far;
      flat.updateProjectionMatrix();
      redraw();
    };
    const frameFlat = () => {
      const aspect = el.clientWidth / Math.max(1, el.clientHeight);
      const tall = Math.tan((perspective.fov * Math.PI) / 360) * distanceFor(aspect);
      flat.top = tall;
      flat.bottom = -tall;
      flat.left = -tall * aspect;
      flat.right = tall * aspect;
      flat.setViewOffset(Math.max(1, el.clientWidth), Math.max(1, el.clientHeight), 0, LIFT, Math.max(1, el.clientWidth), Math.max(1, el.clientHeight));
      flat.updateProjectionMatrix();
    };

    // F-237: the services as solids, picked and dragged; there only on the Services page.
    const mep = servicesLayer({
      parent: () => built,
      canvas,
      camera: () => camera,
      ray: (e) => {
        aimRay(e);
        return ray.ray;
      },
      floorPoint: (e) => {
        const hit = under(e, ['room', 'wall'], true);
        return hit && planPoint(hit.at);
      },
      orbit: (on) => (controls.enabled = on),
      redraw,
      tag: (moving) => tag(moving),
      colour: css,
      live: () => live.current.editing,
    });
    scene.add(mep.overlay);

    /** A model stood in a frame of its own. Until it arrives, or if it cannot, its box stands for it. */
    const stand = (frame: THREE.Object3D, piece: Pick<PlacedPiece, 'src' | 'model'>, size: readonly [number, number, number]) => {
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...size).translate(0, size[1] / 2, 0)), edgeMat);
      outline.raycast = () => undefined;
      outline.userData.outline = true;
      frame.add(outline);
      void furnitureModel(piece.src).then((model) => {
        if (!model || !frame.parent) return;
        const inner = model.clone();
        const holder = new THREE.Group();
        holder.position.set(...piece.model.offset);
        holder.rotation.set(...piece.model.rotation);
        holder.scale.set(...piece.model.scale);
        holder.add(inner);
        holder.userData.model = true;
        inner.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) mesh.userData.own = mesh.material;
        });
        frame.add(holder);
        dress(frame);
        renderer.shadowMap.needsUpdate = true;
        redraw();
      });
    };
    /** How a piece looks in the chosen style. */
    const dress = (frame: THREE.Object3D) => {
      const how = live.current.look;
      const arrived = frame.children.some((c) => c.userData.model);
      for (const child of frame.children) {
        if (child.userData.outline) child.visible = how === 'lines' || !arrived;
        if (!child.userData.model) continue;
        child.visible = how !== 'lines';
        child.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) mesh.material = how === 'white' ? plainMat : (mesh.userData.own as THREE.Material);
        });
      }
    };
    const drop = (group: THREE.Object3D) => {
      // The models' own shapes are shared and stay loaded; only the outlines and boxes made here go.
      group.traverse((o) => {
        if (o.userData.outline || o.userData.box) (o as THREE.Mesh).geometry.dispose();
      });
      group.removeFromParent();
    };
    const furnish = () => {
      const p = live.current;
      for (const group of rooms) drop(group);
      parts = parts.filter((part) => part.kind !== 'object');
      if (hovered?.kind === 'object') hovered = null;
      rooms = p.levels.map((level, index) => {
        const group = new THREE.Group();
        group.position.y = level.elevation;
        scene.add(group);
        for (const f of p.furniture?.fixed ?? []) {
          if (f.levelId !== level.levelId) continue;
          const [w, h, d] = f.size;
          const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), fixedMat);
          mesh.position.set(f.at[0], f.at[2], -f.at[1]);
          mesh.rotation.y = f.turn;
          mesh.castShadow = mesh.receiveShadow = true;
          mesh.userData.box = true;
          mesh.raycast = () => undefined;
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), edgeMat);
          edges.userData.outline = true;
          mesh.add(edges);
          group.add(mesh);
        }
        for (const o of p.furniture?.objects ?? []) {
          if (o.levelId !== level.levelId) continue;
          const size = o.size ?? [0.5, 0.5, 0.5];
          const frame = new THREE.Group();
          frame.position.set(...o.position);
          frame.rotation.set(...o.rotation);
          frame.scale.set(...o.scale);
          group.add(frame);
          const body = new THREE.Mesh(new THREE.BoxGeometry(size[0], Math.max(size[1], 0.03), size[2]).translate(0, Math.max(size[1], 0.03) / 2, 0), invisible);
          body.userData.box = true;
          frame.add(body);
          stand(frame, o, size as [number, number, number]);
          parts.push({ kind: 'object', id: o.objectId, level: index, object: frame, body });
        }
        return group;
      });
      style();
    };
    refurnish.current = furnish;

    // F-274: paint lies over the walls and floors as thin sheets, so a click repaints one and builds nothing again.
    const coats = new Map<string, THREE.MeshStandardMaterial>();
    const coatOf = (finish: string) => {
      let m = coats.get(finish);
      if (!m) coats.set(finish, (m = coatMaterial(finish, redraw)));
      return m;
    };
    let sheets: THREE.Mesh[] = [];
    const sheetFor = (index: number, t: PaintTarget, material: THREE.Material, off?: number): THREE.Mesh | null => {
      const level = live.current.levels[index];
      const part = parts.find((x) => x.level === index && x.id === (t.kind === 'wall' ? t.wallId : t.kind === 'opening' ? t.openingId : t.roomId) && x.kind === (t.kind === 'wall' ? 'wall' : t.kind === 'opening' ? 'opening' : 'room'));
      if (!level || !part) return null;
      const wall = t.kind === 'wall' ? level.walls.find((w) => w.wallId === t.wallId) : undefined;
      const geometry = t.kind === 'wall' ? wall && wallSheet(level, wall, level.openings.filter((o) => o.wallId === t.wallId), t, off) : part.body.geometry.clone();
      if (!geometry) return null;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = true;
      mesh.raycast = () => undefined;
      // Under the wall or floor it lies on, so it moves and hides with it.
      (t.kind === 'wall' ? part.object : part.body).add(mesh);
      return mesh;
    };
    const paint = () => {
      const p = live.current;
      for (const mesh of sheets) {
        mesh.geometry.dispose();
        mesh.removeFromParent();
      }
      sheets = [];
      const shows = p.look === 'shaded' ? (p.coat ?? {}) : {};
      for (const part of parts) {
        if (part.kind === 'room') {
          const finish = shows[keyOf({ kind: 'floor', roomId: part.id })];
          part.body.material = finish ? coatOf(finish) : part.body.userData.own;
        } else if (part.kind === 'opening') {
          const finish = shows[keyOf({ kind: 'opening', openingId: part.id })];
          part.object.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            const own = (mesh.userData.own ??= mesh.material) as THREE.Material;
            if (own === mats.door || own === mats.frame) mesh.material = finish ? coatOf(finish) : own;
          });
        } else if (part.kind === 'wall') {
          // A whole side first, then what each room has of its own over it.
          const own = Object.keys(shows).filter((k) => k.startsWith(`wall|${part.id}|`)).sort((a, b) => Number(!a.endsWith('|')) - Number(!b.endsWith('|')));
          for (const key of own) {
            const [, wallId, face, roomId] = key.split('|') as [string, string, 'a' | 'b', string];
            const mesh = sheetFor(part.level, { kind: 'wall', wallId, face, ...(roomId ? { roomId } : {}) }, coatOf(shows[key]!), roomId ? 0.003 : 0.002);
            if (mesh) sheets.push(mesh);
          }
        }
      }
      redraw();
    };
    recoat.current = paint;
    let aimed: THREE.Mesh[] = [];
    let aimedAt = '';
    /** What the brush would paint, tinted under the pointer. */
    const aimBrush = (index: number, areas: PaintTarget[]) => {
      const now = areas.map(keyOf).join();
      if (now === aimedAt) return;
      aimedAt = now;
      for (const mesh of aimed) {
        mesh.geometry.dispose();
        mesh.removeFromParent();
      }
      // A ceiling is not drawn here, so its floor stands for it.
      aimed = areas.flatMap((t) => sheetFor(index, t.kind === 'ceiling' ? { kind: 'floor', roomId: t.roomId } : t, pickedMat, 0.006) ?? []);
      for (const mesh of aimed) mesh.renderOrder = 22;
      redraw();
    };
    const brushAt = (e: PointerEvent): { index: number; at: PaintTarget } | null => {
      const hit = under(e, ['wall', 'opening', 'room']);
      if (!hit) return null;
      const { part } = hit;
      const level = live.current.levels[part.level]!;
      const wall = part.kind === 'wall' ? level.walls.find((w) => w.wallId === part.id) : undefined;
      return { index: part.level, at: wall ? wallAt(level, wall, planPoint(hit.at)) : part.kind === 'opening' ? { kind: 'opening', openingId: part.id } : { kind: 'floor', roomId: part.id } };
    };
    /** The top of whatever a small thing, such as a lamp, would be set down on. */
    const topAt = (x: number, z: number, size: readonly [number, number, number], not?: Part): number => {
      const p = live.current;
      const level = p.levels[p.levelIndex]!;
      if (Math.max(size[0], size[2]) > 0.6 || size[1] > 0.8) return 0;
      for (const part of parts) {
        if (part.kind !== 'object' || part === not || part.level !== p.levelIndex) continue;
        const o = p.furniture?.objects.find((f) => f.objectId === part.id);
        if (!o || o.on !== 'floor' || o.position[1] > 0.05) continue;
        const [w, h, d] = sizeOf(o);
        // Tables, desks, chests and the like. A sofa's or a bed's box is as high as its back, so nothing is stood on that.
        if (h < 0.3 || h > 1.2 || /sofa|bed$|chair|stool|bench|toilet|bath|couch/i.test(o.name)) continue;
        const local = new THREE.Vector3(x, level.elevation, z).sub(new THREE.Vector3(o.position[0], level.elevation, o.position[2])).applyAxisAngle(new THREE.Vector3(0, 1, 0), -o.rotation[1]);
        if (Math.abs(local.x) < w / 2 && Math.abs(local.z) < d / 2) return h;
      }
      return 0;
    };

    let first = true;
    let hovered: Part | null = null;
    let shownFloor = '';
    const build = () => {
      const { levels: all, services: wanted } = live.current;
      hovered = null;
      sheets = [];
      aimed = [];
      aimedAt = '';
      clear(built);
      drawnServices?.dispose();
      drawnServices = null;
      report?.dispose();
      report = null;
      parts = [];
      cuts = [];
      built = new THREE.Group();
      scene.add(built);
      bounds.makeEmpty();
      stories = all.map((level, index) => {
        const story = new THREE.Group();
        built.add(story);
        const below = all[index - 1];
        const under = below ? below.elevation + Math.max(...below.walls.map((w) => w.height)) : level.elevation - 0.2;
        for (const outline of level.footprint) solid(slabGeometry(outline, Math.min(under, level.elevation - 0.1), level.elevation - 0.012), mats.slab, story);
        for (const r of level.rooms) {
          const mesh = new THREE.Mesh(slabGeometry(r.polygon, level.elevation - 0.012, level.elevation), floorMat(r.type));
          mesh.receiveShadow = true;
          mesh.userData.own = mesh.material;
          story.add(mesh);
          parts.push({ kind: 'room', id: r.roomId, level: index, object: mesh, body: mesh });
        }
        for (const wall of level.walls) {
          const own = level.openings.filter((o) => o.wallId === wall.wallId);
          const stand = new THREE.Group();
          stand.applyMatrix4(wallFrame(wall, level.elevation));
          story.add(stand);
          const body = solid(wallGeometry(wall, own), wall.type === 'exterior' ? mats.exterior : mats.interior, stand);
          parts.push({ kind: 'wall', id: wall.wallId, level: index, object: stand, body });
          for (const o of own) {
            const { group, body: pick } = joinery(o, wall, stand);
            parts.push({ kind: 'opening', id: o.openingId, level: index, object: group, body: pick });
          }
        }
        return story;
      });
      bounds.setFromObject(built);
      if (wanted) {
        drawnServices = buildServices(THREE, wanted.view, { to: toScene, xray: true });
        built.add(drawnServices.group);
      }
      if (live.current.placed) {
        report = reportScene(all, live.current.placed);
        built.add(report.group);
      }
      mep.build();
      const size = bounds.getSize(new THREE.Vector3());
      const middle = bounds.getCenter(new THREE.Vector3());
      const reach = size.length();
      ground.position.set(middle.x, bounds.min.y - 0.01, middle.z);
      ground.scale.set(reach * 6, reach * 6, 1);
      sun.position.copy(middle).add(new THREE.Vector3(-0.55, 1.15, 0.75).multiplyScalar(reach));
      sun.target.position.copy(middle);
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 4 });
      sun.shadow.camera.updateProjectionMatrix();
      controls.maxDistance = reach * 8;
      perspective.far = reach * 14;
      perspective.updateProjectionMatrix();
      if (first) {
        first = false;
        framed = distanceFor(perspective.aspect);
        aim(HOME.clone(), false);
      }
      style();
      paint();
    };
    rebuild.current = () => {
      build();
      furnish();
    };

    /** Colours, what is shown, what is picked: everything that changes without the plan changing. */
    const style = () => {
      const p = live.current;
      scene.background = css('--me-bg', '#eceae5');
      const ink = css('--me-edge', '#2a2723');
      const accent = css('--me-pick', '#c2571a');
      edgeMat.color = ink;
      edgeMat.opacity = p.look === 'lines' ? 1 : p.look === 'xray' ? 0.5 : 0.55;
      cutMat.color = css('--me-cut', '#4a443c');
      pickedMat.color = accent;
      hoverMat.color = accent;
      pickedEdge.color = accent;
      ghostMat.color = accent;
      measureMat.color = accent;
      const seeThrough = p.look === 'xray';
      const plain = p.look === 'white' || p.look === 'lines';
      const page = css('--me-paper', '#ffffff');
      const set = (m: THREE.MeshStandardMaterial, colour: string, opacity = 1) => {
        m.color.set(plain ? '#ffffff' : colour);
        m.emissive.copy(p.look === 'lines' ? page : new THREE.Color(0));
        if (p.look === 'lines') m.color.set('#000000');
        m.envMapIntensity = p.look === 'lines' ? 0 : 1;
        if (m.transparent !== opacity < 1) m.needsUpdate = true;
        m.transparent = opacity < 1;
        m.opacity = opacity;
        m.depthWrite = opacity === 1;
      };
      set(mats.exterior, COLOURS.exterior, seeThrough ? 0.2 : 1);
      set(mats.interior, COLOURS.interior, seeThrough ? 0.2 : 1);
      set(mats.slab, COLOURS.slab, seeThrough ? 0.35 : 1);
      set(mats.door, COLOURS.door, seeThrough ? 0.4 : 1);
      set(mats.frame, COLOURS.frame, seeThrough ? 0.5 : 1);
      set(mats.glass, COLOURS.glass, 0.35);
      for (const [colour, m] of floors) set(m, colour, seeThrough ? 0.35 : 1);
      if ((p.editing || p.placed) && seeThrough) {
        // The building steps back, so what is inside it is what is seen.
        edgeMat.opacity = 0.28;
        for (const [m, opacity] of [[mats.exterior, 0.09], [mats.interior, 0.09], [mats.slab, 0.16], [mats.door, 0.14], [mats.frame, 0.2], [mats.glass, 0.14]] as const) {
          m.opacity = opacity;
          m.depthWrite = false;
        }
        for (const m of floors.values()) m.opacity = 0.22;
      }
      ground.visible = p.look === 'shaded' || p.look === 'white';

      stories.forEach((story, i) => (story.visible = p.alone ? i === p.levelIndex : i <= p.levelIndex));
      rooms.forEach((group, i) => {
        group.visible = stories[i]?.visible ?? false;
        for (const frame of group.children) dress(frame);
      });
      fixedMat.color.set(plain ? '#ffffff' : '#e9e5dc');
      fixedMat.visible = p.look !== 'lines';
      hold(null);
      // Another floor: the camera keeps its angle and moves up or down with it.
      const floorKey = `${p.levelIndex}|${p.alone}`;
      if (floorKey !== shownFloor) {
        const shift = seen().getCenter(new THREE.Vector3()).sub(controls.target);
        if (shownFloor) {
          const next = distanceFor(perspective.aspect);
          camera.position.sub(controls.target).multiplyScalar(framed ? next / framed : 1).add(controls.target).add(shift);
          controls.target.add(shift);
          framed = next;
          frameFlat();
        }
        shownFloor = floorKey;
      }
      if (drawnServices && p.services) {
        drawnServices.show(p.services.show);
        drawnServices.level(p.alone ? (p.levels[p.levelIndex]?.levelId ?? null) : null);
      }
      report?.show(p.levels.filter((_, i) => (p.alone ? i === p.levelIndex : i <= p.levelIndex)).map((l) => l.levelId), p.placed?.only ?? null);
      report?.pick(p.placed?.pick ?? null);
      const planes: THREE.Plane[] = [];
      if (p.section) {
        const { min, max } = seen();
        const at = p.section.at;
        if (p.section.axis === 'height') planes.push(new THREE.Plane(new THREE.Vector3(0, -1, 0), min.y + (max.y - min.y) * at));
        else if (p.section.axis === 'east') planes.push(new THREE.Plane(new THREE.Vector3(-1, 0, 0), min.x + (max.x - min.x) * at));
        else planes.push(new THREE.Plane(new THREE.Vector3(0, 0, -1), min.z + (max.z - min.z) * at));
      }
      renderer.clippingPlanes = planes;
      for (const cut of cuts) cut.visible = planes.length > 0 && !seeThrough;
      renderer.shadowMap.needsUpdate = true;

      mark();
      if (p.tool !== 'measure') {
        measured.length = 0;
        measureLine.visible = false;
      }
      if (p.tool !== 'door' && p.tool !== 'window') ghost.visible = false;
      if (p.tool !== 'paint') aimBrush(0, []);
      canvas.style.cursor = p.tool === 'select' && !p.placing ? '' : 'crosshair';
      tag();
      sketch(null);
      mep.style();
      redraw();
    };
    restyle.current = style;

    const partOf = (s: Selection) => (s ? parts.find((part) => part.kind === s.kind && part.id === s.id) : undefined);
    const mark = () => {
      for (const child of [...overlay.children]) {
        child.traverse((o) => {
          if (o instanceof THREE.LineSegments) o.geometry.dispose();
        });
        overlay.remove(child);
      }
      const tint = (part: Part, material: THREE.Material, outline: boolean) => {
        part.body.updateWorldMatrix(true, false);
        const mesh = new THREE.Mesh(part.body.geometry, material);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(part.body.matrixWorld);
        mesh.renderOrder = 20;
        if (outline) {
          const lines = new THREE.LineSegments(new THREE.EdgesGeometry(part.body.geometry, 25), pickedEdge);
          lines.renderOrder = 21;
          mesh.add(lines);
        }
        overlay.add(mesh);
      };
      const picked = partOf(live.current.selection);
      if (picked && stories[picked.level]?.visible) tint(picked, pickedMat, true);
      if (hovered && hovered !== picked && live.current.tool === 'select') tint(hovered, hoverMat, false);
      redraw();
    };

    // Words over the model: room names, and the size of what is picked or being dragged.
    let words: { el: HTMLElement; at: THREE.Vector3 }[] = [];
    const say = (text: string, at: THREE.Vector3, kind: string) => {
      const span = document.createElement('span');
      span.className = `me-tag ${kind}`;
      span.textContent = text;
      tags.current?.append(span);
      words.push({ el: span, at });
    };
    const tag = (moving?: { text: string; at: THREE.Vector3 }) => {
      tags.current?.replaceChildren();
      words = [];
      const p = live.current;
      const level = p.levels[p.levelIndex];
      if (!level) return;
      if (p.labels)
        for (const r of level.rooms) {
          const c = r.polygon.reduce<Point>((s, q) => [s[0] + q[0] / r.polygon.length, s[1] + q[1] / r.polygon.length], [0, 0]);
          say(`${r.label} · ${r.area.toFixed(1)} m²`, toScene(c[0], c[1], level.elevation + 0.1), 'room');
        }
      if (moving) say(moving.text, moving.at, 'size');
      else if (p.selection?.kind === 'wall') {
        const wall = level.walls.find((w) => w.wallId === p.selection!.id);
        if (wall) say(`${wallLength(wall).toFixed(2)} m`, toScene((wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2, level.elevation + wall.height + 0.15), 'size');
      } else if (p.selection?.kind === 'opening') {
        const o = level.openings.find((x) => x.openingId === p.selection!.id);
        const wall = o && level.walls.find((w) => w.wallId === o.wallId);
        if (o && wall) {
          const { u } = wallAxes(wall);
          const mid = o.offset + o.width / 2;
          say(`${o.width.toFixed(2)} × ${o.height.toFixed(2)} m`, toScene(wall.start[0] + u[0] * mid, wall.start[1] + u[1] * mid, level.elevation + o.sill + o.height + 0.2), 'size');
        }
      }
      else if (p.selection?.kind === 'object') {
        const o = p.furniture?.objects.find((x) => x.objectId === p.selection!.id && x.levelId === level.levelId);
        if (o) {
          const [w, h, d] = sizeOf(o);
          say(`${w.toFixed(2)} × ${d.toFixed(2)} m`, new THREE.Vector3(o.position[0], level.elevation + o.position[1] + h + 0.2, o.position[2]), 'size');
        }
      }
      if (measured.length === 2) say(`${measured[0]!.distanceTo(measured[1]!).toFixed(2)} m`, measured[0]!.clone().lerp(measured[1]!, 0.5), 'size');
    };

    /** F-236: the walls being drawn, up to the pointer, with the length of the piece in hand. */
    const sketch = (hover: DrawPoint | null) => {
      sketched.clear();
      const p = live.current;
      const level = p.levels[p.levelIndex];
      if (p.tool !== 'wall' || !level) return;
      const height = level.walls[0]?.height ?? 2.8;
      const block = (a: Point, b: Point, thick: number) => {
        const mesh = new THREE.Mesh(ghost.geometry, ghostMat);
        mesh.position.copy(toScene((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, level.elevation + height / 2));
        mesh.rotation.y = Math.atan2(b[1] - a[1], b[0] - a[0]);
        mesh.scale.set(Math.hypot(b[0] - a[0], b[1] - a[1]) + thick, height, thick);
        sketched.add(mesh);
      };
      const path = hover ? [...p.draft, hover.at] : [...p.draft];
      path.slice(1).forEach((b, i) => block(path[i]!, b, 0.1));
      // A post marks a start with nothing drawn from it yet, and a point that will join a wall.
      if (path.length === 1) block(path[0]!, path[0]!, 0.14);
      if (hover?.on) block(hover.at, hover.at, 0.24);
      const last = p.draft.at(-1);
      if (hover && last) tag({ text: drawnSize(last, hover.at), at: toScene((last[0] + hover.at[0]) / 2, (last[1] + hover.at[1]) / 2, level.elevation + height + 0.2) });
      redraw();
    };

    /** F-269: the piece in hand, shown where it would go. */
    const hold = (e: PointerEvent | null) => {
      const p = live.current;
      const piece = p.placing;
      const level = p.levels[p.levelIndex];
      if ((piece?.src ?? '') !== heldSrc) {
        for (const child of [...held.children]) drop(child);
        heldSrc = piece?.src ?? '';
        if (piece) {
          const frame = new THREE.Group();
          held.add(frame);
          stand(frame, piece, piece.size);
        }
      }
      heldSpot = null;
      held.visible = false;
      if (!piece || !level || !e) return;
      const hit = under(e, ['room', 'wall'], true);
      if (!hit) return void redraw();
      const at = planPoint(hit.at);
      const spot = fitAt(level, piece, at);
      if (piece.on === 'floor') spot.position[1] = topAt(spot.position[0], spot.position[2], piece.size);
      heldSpot = spot;
      held.visible = true;
      held.position.set(spot.position[0], level.elevation + spot.position[1], spot.position[2]);
      held.rotation.y = spot.turn;
      tag({ text: piece.name, at: held.position.clone().setY(held.position.y + piece.size[1] + 0.25) });
      redraw();
    };

    const ray = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const aimRay = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(pointer, camera);
    };
    /** What the pointer is on: the nearest part on show, past anything a section has cut away. */
    const under = (e: PointerEvent, kinds: Part['kind'][], onlyFloor = false): { part: Part; at: THREE.Vector3 } | null => {
      aimRay(e);
      const bodies = new Map<THREE.Object3D, Part>();
      for (const part of parts) if (kinds.includes(part.kind) && stories[part.level]?.visible && (!onlyFloor || part.level === live.current.levelIndex)) bodies.set(part.body, part);
      for (const hit of ray.intersectObjects([...bodies.keys()], false)) {
        if (renderer.clippingPlanes.some((plane) => (plane as THREE.Plane).distanceToPoint(hit.point) < 0)) continue;
        return { part: bodies.get(hit.object)!, at: hit.point };
      }
      return null;
    };
    const planPoint = (v: THREE.Vector3): Point => [v.x, -v.z];
    const where = (id: string) => {
      for (const level of live.current.levels) {
        const wall = level.walls.find((w) => w.wallId === id);
        if (wall) return { level, wall };
      }
      return null;
    };
    const offsetAt = (wall: ModelWall, at: THREE.Vector3, width: number) => snap(Math.max(0, Math.min(wallLength(wall) - width, alongWall(wall, planPoint(at)) - width / 2)));

    let press: { x: number; y: number } | null = null;
    let carried: { part: Part; piece: PlacedPiece; plane: THREE.Plane; grip: Point; spot: Spot | null } | null = null;
    let drag: { part: Part; wall: ModelWall; opening?: ModelOpening; plane: THREE.Plane; from: Point; by: number; home: THREE.Vector3 } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      glide = null;
      press = { x: e.clientX, y: e.clientY };
      const p = live.current;
      if (p.editing) return void mep.down(e);
      if (p.placing || p.tool !== 'select' || !p.selection || p.selection.kind === 'room') return;
      // Only what is already picked is dragged, so turning the model never moves a wall by accident.
      const hit = under(e, ['wall', 'opening', 'room', 'object']);
      if (!hit || hit.part.id !== p.selection.id) return;
      const piece = hit.part.kind === 'object' ? p.furniture?.objects.find((o) => o.objectId === hit.part.id) : undefined;
      if (piece) {
        controls.enabled = false;
        canvas.setPointerCapture(e.pointerId);
        const at = planPoint(hit.at);
        carried = { part: hit.part, piece, plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.at.y), grip: [planOf(piece)[0] - at[0], planOf(piece)[1] - at[1]], spot: null };
        return;
      }
      const level = p.levels[hit.part.level]!;
      const opening = hit.part.kind === 'opening' ? level.openings.find((o) => o.openingId === hit.part.id) : undefined;
      const wall = level.walls.find((w) => w.wallId === (opening?.wallId ?? hit.part.id));
      if (!wall) return;
      const { u } = wallAxes(wall);
      if (!opening && Math.abs(u[0]) > 1e-6 && Math.abs(u[1]) > 1e-6) return;
      controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
      drag = { part: hit.part, wall, ...(opening ? { opening } : {}), plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.at.y), from: planPoint(hit.at), by: 0, home: hit.part.object.position.clone() };
    };
    const place = (part: Part, wall: ModelWall, by: number, home: THREE.Vector3) => {
      const { n } = wallAxes(wall);
      // An opening slides along its wall's own frame; a wall moves square to itself.
      if (part.kind === 'opening') part.object.position.set(home.x + by, home.y, home.z);
      else part.object.position.copy(home).add(new THREE.Vector3(n[0] * by, 0, -n[1] * by));
    };
    const onMove = (e: PointerEvent) => {
      const p = live.current;
      if (p.editing) return mep.move(e);
      if (p.placed) return;
      if (carried) {
        if (press && !carried.spot && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 5) return;
        aimRay(e);
        const at = ray.ray.intersectPlane(carried.plane, new THREE.Vector3());
        const level = p.levels[carried.part.level]!;
        if (!at) return;
        const [x, y] = planPoint(at);
        const { piece, part, grip } = carried;
        const size = sizeOf(piece);
        const on = piece.on ?? 'floor';
        const spot = fitAt(level, { size, on }, [x + grip[0], y + grip[1]], piece.rotation[1], on === 'wall' ? piece.position[1] : 0);
        if (on === 'floor') spot.position[1] = topAt(spot.position[0], spot.position[2], size, part);
        carried.spot = spot;
        part.object.position.set(...spot.position);
        part.object.rotation.y = spot.turn;
        renderer.shadowMap.needsUpdate = true;
        mark();
        tag({ text: piece.name, at: new THREE.Vector3(spot.position[0], level.elevation + spot.position[1] + size[1] + 0.25, spot.position[2]) });
        return;
      }
      if (p.placing) {
        // Held while a button is down: carried in from the list. A drag that began here turns the model instead.
        if (!press) hold(e);
        return;
      }
      if (drag) {
        aimRay(e);
        const at = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
        if (!at) return;
        const [x, y] = planPoint(at);
        const { u, n } = wallAxes(drag.wall);
        const axis = drag.opening ? u : n;
        let by = snap((x - drag.from[0]) * axis[0] + (y - drag.from[1]) * axis[1]);
        if (drag.opening) by = Math.max(-drag.opening.offset, Math.min(wallLength(drag.wall) - drag.opening.width - drag.opening.offset, by));
        drag.by = by;
        place(drag.part, drag.wall, by, drag.home);
        mark();
        tag({ text: drag.opening ? `${(drag.opening.offset + by).toFixed(2)} m from the corner` : `${by >= 0 ? '+' : '−'}${Math.abs(by).toFixed(2)} m`, at: at.clone().setY(at.y + 0.3) });
        return;
      }
      if (e.buttons) return;
      if (p.tool === 'paint') {
        const found = p.brush && brushAt(e);
        aimBrush(found?.index ?? 0, found ? p.brush!.areas(found.index, found.at) : []);
        return;
      }
      if (p.tool === 'select') {
        const hit = under(e, ['wall', 'opening', 'room', 'object'])?.part ?? null;
        if (hit !== hovered) {
          hovered = hit;
          canvas.style.cursor = !hit ? '' : hit.id === p.selection?.id && hit.kind !== 'room' ? 'grab' : 'pointer';
          mark();
        }
      } else if (p.tool === 'door' || p.tool === 'window') {
        const hit = under(e, ['wall'], true);
        const found = hit && where(hit.part.id);
        ghost.visible = !!found;
        if (found && hit) {
          const width = NEW_WIDTH[p.tool];
          const offset = offsetAt(found.wall, hit.at, width);
          const [height, sill] = p.tool === 'door' ? [2.1, 0] : [1.4, 0.9];
          ghost.matrixAutoUpdate = false;
          ghost.matrix.copy(wallFrame(found.wall, found.level.elevation)).multiply(new THREE.Matrix4().makeTranslation(offset + width / 2, sill + height / 2, 0)).multiply(new THREE.Matrix4().makeScale(width, height, found.wall.thickness + 0.08));
        }
        redraw();
      } else if (p.tool === 'wall') {
        const hit = under(e, ['room', 'wall'], true);
        sketch(hit && snapDraw(p.levels[p.levelIndex]!.walls, planPoint(hit.at), p.draft));
        redraw();
      }
    };
    const onUp = (e: PointerEvent) => {
      const moved = drag;
      const put = carried;
      const pressed = press !== null;
      drag = null;
      carried = null;
      controls.enabled = true;
      const click = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 5;
      press = null;
      const p = live.current;
      if (p.editing) return mep.up(e, !!click && e.button === 0);
      if (p.placed) return;
      if (put) {
        if (!put.spot) return;
        const cancelled = e.type === 'pointercancel';
        const settle = () => {
          if (!parts.includes(put.part)) return;
          put.part.object.position.set(...put.piece.position);
          put.part.object.rotation.set(...put.piece.rotation);
          style();
        };
        if (cancelled) return settle();
        void Promise.resolve(p.onMoveObject?.(put.part.id, put.spot)).then(settle, settle);
        return;
      }
      if (p.placing) {
        if (e.type === 'pointercancel' || (pressed && !click) || e.button !== 0) return;
        hold(e);
        if (heldSpot) p.onPlace?.(heldSpot);
        return;
      }
      if (moved && Math.abs(moved.by) >= SNAP / 2) {
        // Refused: it goes back. Saved: the new plan is drawn over it.
        const settle = () => {
          if (!parts.includes(moved.part)) return;
          place(moved.part, moved.wall, 0, moved.home);
          style();
        };
        void (moved.opening ? p.onMoveOpening(moved.opening.openingId, moved.opening.offset + moved.by) : p.onMoveWall(moved.wall.wallId, moved.by)).then(settle, settle);
        return;
      }
      if (!click || e.button !== 0) return;
      if (p.tool === 'paint') {
        const found = brushAt(e);
        if (found) p.brush?.onPaint(found.index, found.at);
        // The tint goes, so the new paint is seen; it is back at the next surface.
        for (const mesh of aimed) mesh.visible = false;
        return;
      }
      if (p.tool === 'select') {
        const hit = under(e, ['wall', 'opening', 'room', 'object'])?.part;
        return p.onSelect(hit ? { kind: hit.kind, id: hit.id } : null, hit?.level ?? p.levelIndex);
      }
      if (p.tool === 'door' || p.tool === 'window') {
        const hit = under(e, ['wall'], true);
        const found = hit && where(hit.part.id);
        if (found) p.onAddOpening(found.wall.wallId, p.tool, offsetAt(found.wall, hit.at, NEW_WIDTH[p.tool]));
        return;
      }
      if (p.tool === 'wall') {
        const hit = under(e, ['room', 'wall'], true);
        if (hit) p.onDraw(snapDraw(p.levels[p.levelIndex]!.walls, planPoint(hit.at), p.draft));
        return;
      }
      const hit = under(e, ['wall', 'opening', 'room']);
      if (!hit) return;
      if (measured.length === 2) measured.length = 0;
      measured.push(hit.at.clone());
      measureLine.geometry.dispose();
      measureLine.geometry = new THREE.BufferGeometry().setFromPoints(measured.length === 1 ? [measured[0]!, measured[0]!.clone().add(new THREE.Vector3(0, 0.15, 0))] : measured);
      measureLine.visible = true;
      tag();
      redraw();
    };
    const onLeave = () => {
      if (live.current.editing) return mep.leave();
      if (hovered) {
        hovered = null;
        mark();
      }
      ghost.visible = false;
      aimBrush(0, []);
      sketch(null);
      if (live.current.placing) {
        hold(null);
        tag();
      }
      redraw();
    };
    // Before the orbit controls, so a drag of a picked part does not also turn the model.
    canvas.addEventListener('pointerdown', onDown, { capture: true });
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      perspective.aspect = w / h;
      perspective.setViewOffset(w, h, 0, LIFT, w, h);
      if (!bounds.isEmpty()) {
        // A narrower or wider view keeps the same amount of the building in it.
        const next = distanceFor(perspective.aspect);
        if (framed) camera.position.sub(controls.target).multiplyScalar(next / framed).add(controls.target);
        framed = next;
        frameFlat();
      }
      redraw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    const themeWatch = new MutationObserver(() => style());
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => style();
    scheme.addEventListener('change', onScheme);

    let frame = 0;
    let last = performance.now();
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      const real = (now - last) / 1000;
      const dt = Math.min(0.1, real);
      last = now;
      if (glide) {
        // By the clock: on a slow machine it takes fewer steps, not longer.
        glide.t = Math.min(1, glide.t + real / 0.35);
        const k = glide.t * glide.t * (3 - 2 * glide.t);
        camera.position.lerpVectors(glide.from, glide.to, k);
        controls.target.lerpVectors(glide.start, glide.target, k);
        if (glide.t === 1) glide = null;
        dirty = true;
      }
      controls.update();
      if (mep.tick(dt)) dirty = true;
      if (!dirty) return;
      dirty = false;
      report?.camera(camera === flat ? Infinity : camera.position.distanceTo(controls.target));
      renderer.render(scene, camera);
      const w = el.clientWidth;
      const h = el.clientHeight;
      const v = new THREE.Vector3();
      for (const word of words) {
        v.copy(word.at).project(camera);
        word.el.style.display = v.z > 1 ? 'none' : '';
        word.el.style.transform = `translate(-50%, -50%) translate(${(((v.x + 1) / 2) * w).toFixed(1)}px, ${(((1 - v.y) / 2) * h).toFixed(1)}px)`;
      }
      // The cube turns with the model. A page's y runs down, so the up axis is flipped both ways.
      const m = new THREE.Matrix4().makeRotationFromQuaternion(camera.quaternion).invert().elements;
      if (cube.current) cube.current.style.transform = `matrix3d(${[m[0], -m[1]!, m[2], 0, -m[4]!, m[5], -m[6]!, 0, m[8], -m[9]!, m[10], 0, 0, 0, 0, 1].map((x) => x!.toFixed(4)).join(',')})`;
    };
    frame = requestAnimationFrame(loop);

    engine.current = {
      look: (from) =>
        aim(
          from === 'home' ? HOME.clone() : from === 'top' ? new THREE.Vector3(0, 1, 0.0005) : from === 'south' ? new THREE.Vector3(0, 0.12, 1) : from === 'north' ? new THREE.Vector3(0, 0.12, -1) : from === 'east' ? new THREE.Vector3(1, 0.12, 0) : new THREE.Vector3(-1, 0.12, 0),
          true,
        ),
      ortho: (on) => {
        const next = on ? flat : perspective;
        if (next === camera) return;
        glide = null;
        next.position.copy(camera.position);
        next.quaternion.copy(camera.quaternion);
        camera = next;
        (controls as { object: THREE.Camera }).object = next;
        frameFlat();
        controls.update();
        redraw();
      },
      update: style,
      zoom: () => void (live.current.editing && bring(mep.box(), live.current.editing.zoom.to === 'pick' ? 1.5 : 2.4)),
    };
    build();
    furnish();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      themeWatch.disconnect();
      scheme.removeEventListener('change', onScheme);
      controls.dispose();
      drawnServices?.dispose();
      report?.dispose();
      mep.dispose();
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      for (const m of [...Object.values(mats), ...floors.values(), edgeMat, cutMat, pickedMat, hoverMat, pickedEdge, ghostMat, measureMat, invisible, groundMat, plainMat, fixedMat]) m.dispose();
      environment.dispose();
      room.dispose();
      pmrem.dispose();
      for (const m of coats.values()) {
        m.map?.dispose();
        m.dispose();
      }
      renderer.dispose();
      canvas.remove();
      tags.current?.replaceChildren();
      engine.current = null;
      rebuild.current = null;
      restyle.current = null;
      refurnish.current = null;
      recoat.current = null;
    };
  }, []);

  const furnished = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) rebuild.current?.();
    mounted.current = true;
  }, [levels, services?.view, editing?.view, placed?.marks]);
  useEffect(() => {
    if (furnished.current) refurnish.current?.();
    furnished.current = true;
  }, [furniture]);
  useEffect(() => recoat.current?.(), [coat, look]);
  useEffect(() => restyle.current?.(), [placing, levelIndex, alone, selection, tool, draft, look, section, labels, services?.show, editing, placed]);
  useEffect(() => engine.current?.ortho(ortho), [ortho]);
  const zoomed = editing?.zoom.n ?? 0;
  useEffect(() => void (zoomed && engine.current?.zoom()), [zoomed]);

  const face = (from: Parameters<Api['look']>[0], label: string, cls: string) => (
    <button type="button" className={`me-face ${cls}`} tabIndex={-1} aria-hidden="true" onClick={() => engine.current?.look(from)}>
      {label}
    </button>
  );
  if (failed)
    return (
      <div className="placeholder">3D graphics are off in this browser. Turn on graphics acceleration in its settings and reload, or use the Plan view: it has the same tools.</div>
    );
  return (
    <div className="me-3d">
      <div ref={host} className="me-3d-host" role="img" aria-label={`${levels[levelIndex]?.name ?? 'The building'} in 3D. ${placed ? 'What the colours are is in the key.' : editing ? 'Pick pipes, cables and devices from the list to change them with the keyboard.' : 'Pick rooms, walls, doors and windows from the list to edit them with the keyboard.'}`} />
      <div ref={tags} className="me-tags" aria-hidden="true" />
      <div className="me-orient">
        <div className="me-cube-box">
          <div ref={cube} className="me-cube">
            {face('top', 'Top', 'top')}
            {face('south', 'Front', 'south')}
            {face('north', 'Back', 'north')}
            {face('east', 'Right', 'east')}
            {face('west', 'Left', 'west')}
          </div>
        </div>
        <div className="me-orient-row">
          <button type="button" onClick={() => engine.current?.look('home')} title="The whole building, from the corner">
            Home
          </button>
          <select aria-label="Look from" value="" onChange={(e) => engine.current?.look(e.target.value as 'top')}>
            <option value="" disabled>
              View
            </option>
            <option value="top">Top</option>
            <option value="south">Front</option>
            <option value="north">Back</option>
            <option value="east">Right</option>
            <option value="west">Left</option>
          </select>
          <button type="button" aria-pressed={ortho} onClick={() => setOrtho(!ortho)} title="No perspective: parallel lines stay parallel, as in a drawing">
            Flat
          </button>
        </div>
      </div>
    </div>
  );
}
