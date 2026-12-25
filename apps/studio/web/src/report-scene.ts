/**
 * F-245: a report's devices in the 3D model: detectors, luminaires, cameras, panels, columns. Each is drawn at its real
 * size, with a dot in its colour that keeps one size on the screen, so it is found from outside the house.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildServices, type ServicesView } from '@openarch3d/services/three';
import { toScene, type ModelLevel, type Point } from './model-geometry.js';
import { stand, type ReportMark } from './report-marks.js';

export interface PlacedMarks {
  marks: readonly ReportMark[];
  colours: Record<string, string>;
  /** Only this kind, or null for all. */
  only: string | null;
  /** The one picked in the list, by its place in `marks`. */
  pick?: number | null;
}

/** The device a mark is drawn as. */
const DEVICE: Record<string, string> = { smoke: 'smoke-detector', heat: 'heat-detector', ap: 'wifi', cctv: 'camera', doorphone: 'door-phone', downlight: 'light' };
const SOLIDS = new Set(['column', 'beam', 'footing', 'solar', 'route']);
/** Nearer than this the devices themselves are plain to see, and their dots step aside. */
const NEAR = 6;

export function reportScene(levels: readonly ModelLevel[], { marks, colours }: PlacedMarks) {
  const group = new THREE.Group();
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => {
    trash.push(x);
    return x;
  };
  const floors = new Map(levels.map((l) => [l.levelId, l]));
  const colour = (kind: string) => colours[kind] ?? '#6b7280';
  const pieces: { kind: string; levelId: string; object: THREE.Object3D; dots?: boolean }[] = [];
  const add = (kind: string, levelId: string, object: THREE.Object3D, dots = false) => {
    group.add(object);
    pieces.push({ kind, levelId, object, dots });
  };
  const matter = (color: string, more: THREE.MeshStandardMaterialParameters = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...more }));

  // Devices, by the same shapes as the Services page.
  const standing = marks.filter((m) => !m.outline && !SOLIDS.has(m.kind) && floors.has(m.levelId)).map((m, i) => ({ m, id: `r${i}`, ...stand(floors.get(m.levelId)!, m) }));
  const facing = new Map(standing.map((s) => [s.id, s]));
  const view = { runs: [], marks: standing.map((s) => ({ id: s.id, system: 'electrical', group: 'fire', kind: DEVICE[s.m.kind] ?? s.m.kind, at: [s.at[0], s.at[1]], z: s.at[2], color: colour(s.m.kind), levelId: s.m.levelId, label: s.m.kind })) } as unknown as ServicesView;
  const devices = buildServices(THREE, view, { to: toScene, solid: { place: (mark) => ({ floor: floors.get(mark.levelId)!.elevation, facing: facing.get(mark.id!)!.facing }) } });
  group.add(devices.group);
  for (const part of devices.parts) pieces.push({ kind: facing.get(part.id)!.m.kind, levelId: part.levelId, object: part.object });

  // Their dots, one cloud for each kind on each floor.
  const face = document.createElement('canvas');
  face.width = face.height = 64;
  const pen = face.getContext('2d')!;
  pen.fillStyle = '#ffffff';
  pen.beginPath();
  pen.arc(32, 32, 30, 0, 7);
  pen.fill();
  const round = keep(new THREE.CanvasTexture(face));
  const clouds = new Map<string, { kind: string; levelId: string; at: number[] }>();
  for (const s of standing) {
    const key = `${s.m.kind}|${s.m.levelId}`;
    const cloud = clouds.get(key) ?? { kind: s.m.kind, levelId: s.m.levelId, at: [] };
    cloud.at.push(...toScene(...s.at).toArray());
    clouds.set(key, cloud);
  }
  for (const { kind, levelId, at } of clouds.values()) {
    const geometry = keep(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(at, 3)));
    const pair = new THREE.Group();
    for (const [color, size, order] of [['#ffffff', 14, 20], [colour(kind), 10, 21]] as const) {
      const cloud = new THREE.Points(geometry, keep(new THREE.PointsMaterial({ color, size, sizeAttenuation: false, map: round, alphaTest: 0.5, depthTest: false, toneMapped: false })));
      cloud.renderOrder = order;
      pair.add(cloud);
    }
    add(kind, levelId, pair, true);
  }

  const boxes = (kind: string, levelId: string, geometries: THREE.BufferGeometry[], material: THREE.Material) => {
    if (!geometries.length) return;
    const merged = keep(mergeGeometries(geometries));
    for (const g of geometries) g.dispose();
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = true;
    add(kind, levelId, mesh);
  };
  const block = (w: number, h: number, d: number, at: THREE.Vector3, turn = 0) => new THREE.BoxGeometry(w, h, d).rotateY(turn).translate(at.x, at.y, at.z);

  for (const level of levels) {
    const here = marks.filter((m) => m.levelId === level.levelId);
    const top = level.elevation + level.height;

    // F-254: rooms, walls, doors and windows, coloured in.
    const areas = new Map<string, THREE.BufferGeometry[]>();
    for (const m of here) {
      if (!m.outline) continue;
      // Walls stand to a little under their height, so what is in the rooms is seen over them.
      const tall = m.kind === 'cost-wall' ? 0.06 : (m.tall ?? 0.03);
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(m.outline.map(([x, y]) => new THREE.Vector2(x, y))), { depth: tall, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, level.elevation + (m.up ?? 0) + 0.02, 0);
      areas.set(m.kind, [...(areas.get(m.kind) ?? []), g]);
    }
    for (const [kind, list] of areas) boxes(kind, level.levelId, list, matter(colour(kind), { transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide }));

    // The light each luminaire throws down.
    const lamps = here.filter((m) => m.kind === 'downlight');
    if (lamps.length) {
      const long = level.height - 0.1;
      const cone = keep(new THREE.ConeGeometry(long * 0.28, long, 24, 1, true));
      const glow = new THREE.InstancedMesh(cone, keep(new THREE.MeshBasicMaterial({ color: '#ffc94d', transparent: true, opacity: 0.1, depthWrite: false })), lamps.length);
      lamps.forEach((m, i) => glow.setMatrixAt(i, new THREE.Matrix4().setPosition(toScene(...m.at, top - 0.05 - long / 2))));
      glow.frustumCulled = false;
      add('downlight', level.levelId, glow);
    }

    // The longest way out, along the floor, with arrows the way people go.
    const way = here.filter((m) => m.kind === 'route' && m.to);
    const strips = way.flatMap((m) => {
      const [a, b] = [toScene(...m.at, level.elevation + 0.05), toScene(...m.to!, level.elevation + 0.05)];
      const d = b.clone().sub(a);
      const long = d.length();
      if (long < 0.05) return [];
      const turn = Math.atan2(-d.z, d.x);
      const count = Math.max(1, Math.floor(long / 1.6));
      const arrows = Array.from({ length: count }, (_, i): THREE.BufferGeometry => {
        const at = a.clone().addScaledVector(d, (i + 0.5) / count);
        return new THREE.ConeGeometry(0.2, 0.42, 4).rotateZ(-Math.PI / 2).scale(1, 0.2, 1).rotateY(turn).translate(at.x, at.y + 0.03, at.z);
      });
      return [block(long + 0.09, 0.02, 0.09, a.clone().addScaledVector(d, 0.5), turn), ...arrows];
    });
    if (strips.length) boxes('route', level.levelId, strips, matter(colour('route'), { emissive: colour('route'), emissiveIntensity: 0.4 }));

    // Panels in tilted rows on their legs, over a roof the model does not draw.
    const panels = here.filter((m) => m.kind === 'solar' && m.size);
    if (panels.length) {
      const glass: THREE.BufferGeometry[] = [];
      const metal: THREE.BufferGeometry[] = [];
      for (const m of panels) {
        const [w, run] = m.size!;
        const tilt = ((m.tilt ?? 0) * Math.PI) / 180;
        const long = run / Math.max(0.2, Math.cos(tilt));
        const rise = Math.abs(Math.sin(tilt) * long);
        const mid = toScene(...m.at, top + 0.35 + rise / 2);
        const tilted = (g: THREE.BufferGeometry, lift: number) => g.translate(0, lift, 0).rotateX(tilt).translate(mid.x, mid.y, mid.z);
        metal.push(tilted(new THREE.BoxGeometry(w, 0.035, long), 0));
        for (const [x, z] of [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]] as const) glass.push(tilted(new THREE.BoxGeometry(w / 2 - 0.05, 0.012, long / 3 - 0.05).translate((x * w) / 4, 0, (z * long) / 3), 0.02));
        for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          const up = 0.35 + rise / 2 - z * Math.sin(tilt) * long * 0.4;
          metal.push(block(0.04, up, 0.04, new THREE.Vector3(mid.x + x * w * 0.4, top + up / 2, mid.z + z * run * 0.4)));
        }
      }
      boxes('solar', level.levelId, metal, matter('#c3c9cf', { metalness: 0.5, roughness: 0.4 }));
      boxes('solar', level.levelId, glass, matter(colour('solar'), { metalness: 0.2, roughness: 0.25 }));
      const roof = level.footprint.map((outline) => new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))), { depth: 0.12, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, top - 0.12, 0));
      if (roof.length) {
        const merged = keep(mergeGeometries(roof));
        for (const g of roof) g.dispose();
        add('', level.levelId, new THREE.Mesh(merged, matter('#cfc8bb', { transparent: true, opacity: 0.55, depthWrite: false })));
      }
    }

    // The frame is sized once and stands on every storey that covers it.
    const frame = marks.filter((m) => m.kind === 'column' || m.kind === 'beam');
    if (frame.length) {
      const inside = (p: Point) => level.footprint.some((outline) => near(p, outline));
      const first = level === levels[0];
      const foot = first ? level.elevation - 1.2 : level.elevation;
      boxes('column', level.levelId, frame.filter((m) => m.kind === 'column' && m.size && inside(m.at)).map((m) => block(m.size![0], top - foot, m.size![1], toScene(...m.at, (top + foot) / 2))), matter(colour('column')));
      boxes(
        'beam',
        level.levelId,
        frame
          .filter((m) => m.kind === 'beam' && m.to && inside(m.at) && inside(m.to))
          .map((m) => {
            const [a, b] = [toScene(...m.at, top - (m.tall ?? 0.3) / 2), toScene(...m.to!, top - (m.tall ?? 0.3) / 2)];
            const d = b.clone().sub(a);
            return block(d.length(), m.tall ?? 0.3, m.wide ?? 0.23, a.clone().addScaledVector(d, 0.5), Math.atan2(-d.z, d.x));
          }),
        matter(colour('beam')),
      );
      if (first) boxes('footing', level.levelId, marks.filter((m) => m.kind === 'footing' && m.size).map((m) => block(m.size![0], m.tall ?? 0.4, m.size![1], toScene(...m.at, foot - (m.tall ?? 0.4) / 2))), matter(colour('footing')));
    }
  }

  // A ring round the one picked, the same size on the screen from anywhere.
  const ringCanvas = document.createElement('canvas');
  ringCanvas.width = ringCanvas.height = 64;
  const brush = ringCanvas.getContext('2d')!;
  brush.strokeStyle = '#ffffff';
  brush.lineWidth = 9;
  brush.arc(32, 32, 26, 0, 7);
  brush.stroke();
  const ringFace = keep(new THREE.CanvasTexture(ringCanvas));
  const ringAt = keep(new THREE.BufferGeometry());
  const ring = new THREE.Points(ringAt, keep(new THREE.PointsMaterial({ color: '#c2571a', size: 34, sizeAttenuation: false, map: ringFace, transparent: true, depthTest: false, toneMapped: false })));
  ring.renderOrder = 30;
  ring.frustumCulled = false;
  ring.visible = false;
  group.add(ring);

  const shows = { levels: new Set<string>(), only: null as string | null, close: false };
  const apply = () => {
    for (const p of pieces) p.object.visible = shows.levels.has(p.levelId) && (!shows.only || !p.kind || p.kind === shows.only) && !(p.dots && shows.close);
  };
  return {
    group,
    show(on: readonly string[], only: string | null) {
      shows.levels = new Set(on);
      shows.only = only;
      apply();
    },
    pick(index: number | null) {
      const m = index === null ? undefined : marks[index];
      const level = m && floors.get(m.levelId);
      ring.visible = !!level;
      if (!m || !level) return;
      const up = m.outline ? level.elevation + (m.up ?? 0) + (m.tall ?? 0) / 2 : m.kind === 'solar' ? level.elevation + level.height + 0.4 : SOLIDS.has(m.kind) ? level.elevation + level.height / 2 : 0;
      ringAt.setAttribute('position', new THREE.Float32BufferAttribute(toScene(...(up ? ([...m.at, up] as [number, number, number]) : stand(level, m).at)).toArray(), 3));
    },
    /** The dots step aside when the camera is close. */
    camera(distance: number) {
      if (distance < NEAR === shows.close) return;
      shows.close = distance < NEAR;
      apply();
    },
    dispose() {
      devices.dispose();
      for (const t of trash) t.dispose();
    },
  };
}

/** In an outline, or within a wall's thickness of its edge, where the outer columns stand. */
function near(p: Point, outline: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [a, b] = [outline[i]!, outline[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2));
    if (Math.hypot(a[0] + t * (b[0] - a[0]) - p[0], a[1] + t * (b[1] - a[1]) - p[1]) < 0.35) return true;
  }
  return inside;
}
