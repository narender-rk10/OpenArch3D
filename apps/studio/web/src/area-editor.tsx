import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { api, type Project } from './api.js';
import { askAssistant } from './ask.js';
import { cornersOf, type CatalogueItem } from './furniture-fit.js';
import { FurniturePanel, uploadModel } from './furniture-panel.js';
import { SizeField } from './size-field.js';
import './model-editor.css';

type Point = [number, number];

interface Road {
  roadId: string;
  name?: string;
  kind: 'highway' | 'avenue' | 'street' | 'lane';
  centerline: Point[];
  width: number;
  lanes?: number;
}
interface Rail {
  railId: string;
  name?: string;
  kind: 'rail' | 'metro' | 'tram';
  centerline: Point[];
  tracks: number;
  level?: 'ground' | 'elevated' | 'underground';
}
interface Parcel {
  parcelId: string;
  name?: string;
  polygon: Point[];
  zone: string;
  setback?: number;
  massing?: { floors: number; coverage: number; floorHeight?: number };
  buildingId?: string;
}
interface Placement {
  placeId: string;
  defId: string;
  at: Point | { along: string; t: number; offset?: number };
  rotation?: number;
}
/** F-272: a catalogue piece or an uploaded model standing outdoors. */
interface OutdoorItem {
  itemId: string;
  name: string;
  src: string;
  at: Point;
  turn: number;
  scale: [number, number, number];
  size: [number, number, number];
}
type ItemEdit =
  | { type: 'placeItem'; src: string; at: Point; turn: number }
  | { type: 'setItem'; itemId: string; at?: Point; turn?: number; scale?: [number, number, number] }
  | { type: 'copyItem'; itemId: string; at: Point }
  | { type: 'removeItem'; itemId: string };
interface Area {
  name: string;
  scale?: string;
  boundary: Point[];
  roads: Road[];
  rails: Rail[];
  parcels: Parcel[];
  objects?: Placement[];
  items?: OutdoorItem[];
  context?: {
    source: string;
    buildings: { outline: Point[]; height: number; name?: string; estimated?: boolean }[];
    areas: { kind: 'park' | 'water' | 'platform'; polygon: Point[]; name?: string }[];
  };
}
interface DesignedBuilding {
  index: number;
  buildingId: string;
  name: string;
  origin: Point;
  outline: Point[] | null;
}
interface AreaData {
  area: Area | null;
  buildings: DesignedBuilding[];
  issues: { message: string; hint: string }[];
}

type Selection =
  | { kind: 'road' | 'rail' | 'plot' | 'existing' | 'object' | 'item' | 'building'; index: number }
  | null;
type Tool = 'select' | 'plot' | 'road';

/** F-259: something chosen from the list beside the map, to show on it. `turn` moves on with each press. */
export interface MapFocus {
  kind: 'plot' | 'building';
  id: string;
  turn: number;
}

const ZONES = ['residential', 'commercial', 'office', 'mixed', 'school', 'civic', 'industrial', 'park', 'parking'];
const ZONE_FILL: Record<string, string> = {
  residential: '#f3d9a4',
  commercial: '#f0b8a8',
  office: '#b9cbe8',
  mixed: '#e3c3e6',
  school: '#f6e48f',
  civic: '#c9b8e8',
  industrial: '#cfc6bb',
  park: '#a9d39a',
  parking: '#d4d4d4',
};
const SCALES = ['site', 'campus', 'neighbourhood', 'city', 'region', 'country'];

const round = (n: number) => Math.round(n * 100) / 100;
const shift = (points: Point[], by: Point): Point[] => points.map(([x, y]) => [round(x + by[0]), round(y + by[1])]);
/** The middle of an outline's box, east and north. */
const middleOf = (points: readonly Point[]): Point => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};
const outlineOf = (i: Pick<OutdoorItem, 'at' | 'turn' | 'size' | 'scale'>) => cornersOf(i.at, i.turn, i.size[0] * i.scale[0], i.size[2] * i.scale[2]);
const flip = (points: readonly Point[]) => points.map(([x, y]) => `${x},${-y}`).join(' ');
const nameOf = (base: string, taken: Set<string>) => {
  let n = taken.size + 1;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
};

/**
 * F-175: the outer area of a project, of any size, edited by hand: seen from above, every road, rail
 * line, plot, existing building, object and designed building can be chosen, moved or removed, plots
 * and roads drawn, and their details changed. Each change is checked on the server before it is kept.
 */
export function AreaEditor({ project, version, onChanged, list, focus }: { project: Project; version: number; onChanged: () => void; /** F-259: what the project holds, above the details of what is chosen. */ list?: ReactNode; focus?: MapFocus | null }) {
  const [data, setData] = useState<AreaData | null>(null);
  const [problem, setProblem] = useState<{ message: string; hint?: string } | null>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [tool, setTool] = useState<Tool>('select');
  const [selected, setSelected] = useState<Selection>(null);
  const [drawing, setDrawing] = useState<Point[]>([]);
  const [hover, setHover] = useState<Point | null>(null);
  const [dragBy, setDragBy] = useState<Point | null>(null);
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ kind: 'pan' | 'move'; start: Point; client: Point; view?: { x: number; y: number; w: number; h: number } } | null>(null);
  const history = useRef<{ district: Area; origins: Point[] }[]>([]);
  const ownEdits = useRef(0);
  // F-272: things placed outdoors.
  const [adding, setAdding] = useState(false);
  const [placing, setPlacing] = useState<CatalogueItem | null>(null);
  const [ghost, setGhost] = useState<Point | null>(null);
  const [uploads, setUploads] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);

  const load = useCallback(async () => {
    const result = await api<AreaData>(`/projects/${project.id}/area`);
    setData(result);
    return result;
  }, [project.id]);

  useEffect(() => {
    if (ownEdits.current > 0) {
      ownEdits.current--;
      return;
    }
    let live = true;
    load()
      .then((result) => {
        if (!live || !result.area) return;
        history.current = [];
        const xs = result.area.boundary.map((p) => p[0]);
        const ys = result.area.boundary.map((p) => p[1]);
        const pad = Math.max(10, (Math.max(...xs) - Math.min(...xs)) * 0.03);
        setView((current) => current ?? { x: Math.min(...xs) - pad, y: -Math.max(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + 2 * pad, h: Math.max(...ys) - Math.min(...ys) + 2 * pad });
      })
      .catch((error: Error) => live && setProblem({ message: error.message }));
    return () => {
      live = false;
    };
  }, [load, version]);

  const send = useCallback(
    async (patch: unknown[], note: string, isUndo = false) => {
      if (!data?.area) return;
      setBusy(true);
      setProblem(null);
      setSaved('');
      const before = { district: data.area, origins: data.buildings.map((b) => b.origin) };
      try {
        const result = await api<{ notes: string[] }>(`/projects/${project.id}/area`, { patch });
        if (!isUndo) history.current.push(before);
        await load();
        setSaved([note, ...result.notes].join(' '));
        ownEdits.current++;
        onChanged();
      } catch (error) {
        const failure = error as Error & { hint?: string };
        setProblem({ message: failure.message, ...(failure.hint ? { hint: failure.hint } : {}) });
      } finally {
        setBusy(false);
        setDragBy(null);
      }
    },
    [data, project.id, load, onChanged],
  );

  /** F-272: changes to a piece are saved one after another, and it follows the hand at once, so quick clicks all count. */
  const sendItem = useCallback(
    (edit: ItemEdit, note: string) => {
      if (!data?.area) return;
      const before = { district: data.area, origins: data.buildings.map((b) => b.origin) };
      setProblem(null);
      setSaved('');
      if (edit.type === 'setItem') {
        setData((d) => (d?.area ? { ...d, area: { ...d.area, items: (d.area.items ?? []).map((i) => (i.itemId === edit.itemId ? { ...i, ...(edit.at ? { at: edit.at } : {}), ...(edit.turn !== undefined ? { turn: edit.turn } : {}), ...(edit.scale ? { scale: edit.scale } : {}) } : i)) } } : d));
      }
      waiting.current++;
      queue.current = queue.current.then(async () => {
        let made: { itemId?: string; notes: string[] } | null = null;
        try {
          made = await api<{ itemId?: string; notes: string[] }>(`/projects/${project.id}/area`, { item: edit });
          history.current.push(before);
          setSaved([note, ...made.notes].join(' '));
          ownEdits.current++;
          onChanged();
        } catch (error) {
          const failure = error as Error & { hint?: string };
          setProblem({ message: failure.message, ...(failure.hint ? { hint: failure.hint } : {}) });
        }
        // What the server holds, once nothing more is on its way.
        if (--waiting.current > 0) return;
        const now = await load().catch(() => null);
        if (made && (edit.type === 'placeItem' || edit.type === 'copyItem')) {
          const index = (now?.area?.items ?? []).findIndex((i) => i.itemId === made.itemId);
          if (index >= 0) setSelected({ kind: 'item', index });
        }
      });
    },
    [data, project.id, load, onChanged],
  );

  const upload = async (file: File) => {
    setProblem(null);
    setSaved('Uploading the model…');
    try {
      const item = await uploadModel(file);
      setUploads((n) => n + 1);
      setPlacing(item);
      setSaved(`${item.name} is ready. Click on the map where it goes.`);
    } catch (error) {
      setSaved('');
      setProblem({ message: (error as Error).message });
    }
  };

  /** A point on screen in area metres, east and north. */
  const toArea = useCallback((clientX: number, clientY: number): Point => {
    const element = svg.current;
    const matrix = element?.getScreenCTM();
    if (!element || !matrix) return [0, 0];
    const p = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return [round(p.x), round(-p.y)];
  }, []);

  // F-259: chosen in the list: it is chosen on the map too, and the map moves to it.
  useEffect(() => {
    if (!focus || !data?.area) return;
    const index = focus.kind === 'plot' ? data.area.parcels.findIndex((p) => p.parcelId === focus.id) : data.buildings.findIndex((b) => b.buildingId === focus.id);
    if (index < 0) return;
    const outline = focus.kind === 'plot' ? data.area.parcels[index]!.polygon : data.buildings[index]!.outline;
    setTool('select');
    setDrawing([]);
    setSelected({ kind: focus.kind, index: focus.kind === 'plot' ? index : data.buildings[index]!.index });
    if (!outline) return;
    const [cx, cy] = middleOf(outline);
    const reach = Math.max(...outline.map((p) => Math.hypot(p[0] - cx, p[1] - cy)));
    setView((v) => {
      if (!v) return v;
      const w = Math.max(80, reach * 6);
      const h = (v.h / v.w) * w;
      return { x: cx - w / 2, y: -cy - h / 2, w, h };
    });
    // Only a press in the list moves the map, not every save.
  }, [focus]);

  const area = data?.area ?? null;
  const parcelOf = useMemo(() => new Map((area?.parcels ?? []).flatMap((p, i) => (p.buildingId ? [[p.buildingId, i] as const] : []))), [area]);

  if (!project.specId) return <div className="placeholder">The map appears here once there is one.</div>;
  if (!data) return <div className="placeholder">{problem ? problem.message : 'Loading the map…'}</div>;
  if (!area || !view) return <div className="placeholder">This project has no map yet. Ask the assistant to plan a township.</div>;

  const zoom = (factor: number, about?: Point) => {
    setView((v) => {
      if (!v) return v;
      const cx = about ? about[0] : v.x + v.w / 2;
      const cy = about ? -about[1] : v.y + v.h / 2;
      const w = Math.min(Math.max(v.w * factor, 20), 50000);
      const h = (v.h / v.w) * w;
      return { x: cx - ((cx - v.x) / v.w) * w, y: cy - ((cy - v.y) / v.h) * h, w, h };
    });
  };

  /** What a drag of the selected thing by `by` metres changes. */
  const movePatch = (selection: NonNullable<Selection>, by: Point): unknown[] => {
    const { kind, index } = selection;
    if (kind === 'road') return [{ op: 'replace', path: `/district/roads/${index}/centerline`, value: shift(area.roads[index]!.centerline, by) }];
    if (kind === 'rail') return [{ op: 'replace', path: `/district/rails/${index}/centerline`, value: shift(area.rails[index]!.centerline, by) }];
    if (kind === 'existing') return [{ op: 'replace', path: `/district/context/buildings/${index}/outline`, value: shift(area.context!.buildings[index]!.outline, by) }];
    if (kind === 'object') {
      const at = area.objects![index]!.at;
      return Array.isArray(at) ? [{ op: 'replace', path: `/district/objects/${index}/at`, value: shift([at], by)[0] }] : [];
    }
    if (kind === 'plot' || kind === 'building') {
      const plotIndex = kind === 'plot' ? index : parcelOf.get(data.buildings[index]!.buildingId);
      const ops: unknown[] = [];
      if (plotIndex !== undefined) ops.push({ op: 'replace', path: `/district/parcels/${plotIndex}/polygon`, value: shift(area.parcels[plotIndex]!.polygon, by) });
      // A designed building moves with its plot.
      const buildingId = kind === 'building' ? data.buildings[index]!.buildingId : area.parcels[index]!.buildingId;
      const building = data.buildings.find((b) => b.buildingId === buildingId);
      if (building) ops.push({ op: 'replace', path: `/buildings/${building.index}/origin`, value: shift([building.origin], by)[0] });
      return ops;
    }
    return [];
  };

  const removePatch = removeOps;
  const removeSelected = () => {
    if (!selected) return;
    if (selected.kind === 'item') sendItem({ type: 'removeItem', itemId: area.items![selected.index]!.itemId }, 'Removed.');
    else if (removePatch(selected).length) void send(removePatch(selected), 'Removed.');
    setSelected(null);
  };
  const put = (item: CatalogueItem, at: Point) => {
    setPlacing(null);
    setGhost(null);
    sendItem({ type: 'placeItem', src: item.src, at, turn: 0 }, `${item.name} placed.`);
  };

  const finishDrawing = () => {
    // A double-click lands twice on the same spot: keep points at least half a metre apart.
    const points = drawing.filter((p, i) => i === 0 || Math.hypot(p[0] - drawing[i - 1]![0], p[1] - drawing[i - 1]![1]) >= 0.5);
    if (tool === 'plot' && points.length >= 3) {
      const taken = new Set(area.parcels.map((p) => p.parcelId));
      const parcelId = nameOf('plot', taken);
      void send([{ op: 'add', path: '/district/parcels/-', value: { parcelId, name: `Plot ${taken.size + 1}`, polygon: points, zone: 'residential' } }], 'Plot added.');
    } else if (tool === 'road' && points.length >= 2) {
      const taken = new Set(area.roads.map((r) => r.roadId));
      const roadId = nameOf('road', taken);
      void send([{ op: 'add', path: '/district/roads/-', value: { roadId, name: `New road ${taken.size + 1}`, kind: 'street', centerline: points, width: 12 } }], 'Road added.');
    }
    setDrawing([]);
  };

  const onDown = (event: ReactPointerEvent<SVGSVGElement>, hit?: NonNullable<Selection>) => {
    if (busy) return;
    // It lands where the pointer is let go.
    if (placing) return void event.stopPropagation();
    const at = toArea(event.clientX, event.clientY);
    if (tool !== 'select') {
      event.stopPropagation();
      setDrawing((points) => [...points, at]);
      return;
    }
    event.stopPropagation();
    (event.currentTarget.ownerSVGElement ?? event.currentTarget).setPointerCapture?.(event.pointerId);
    if (hit) {
      setSelected(hit);
      gesture.current = { kind: 'move', start: at, client: [event.clientX, event.clientY] };
    } else {
      setSelected(null);
      gesture.current = { kind: 'pan', start: at, client: [event.clientX, event.clientY], view };
    }
  };

  const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const at = toArea(event.clientX, event.clientY);
    if (tool !== 'select') setHover(at);
    if (placing) setGhost(at);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'pan' && g.view) {
      const rect = svg.current!.getBoundingClientRect();
      const perPixel = g.view.w / rect.width;
      setView({ ...g.view, x: g.view.x - (event.clientX - g.client[0]) * perPixel, y: g.view.y - (event.clientY - g.client[1]) * perPixel });
    } else if (g.kind === 'move') {
      setDragBy([round(at[0] - g.start[0]), round(at[1] - g.start[1])]);
    }
  };

  const onUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (placing) return put(placing, toArea(event.clientX, event.clientY));
    const g = gesture.current;
    gesture.current = null;
    if (g?.kind === 'move' && selected && dragBy && Math.hypot(dragBy[0], dragBy[1]) > 0.3) {
      if (selected.kind === 'item') {
        const item = area.items![selected.index]!;
        setDragBy(null);
        return sendItem({ type: 'setItem', itemId: item.itemId, at: shift([item.at], dragBy)[0]! }, `${item.name} moved.`);
      }
      const patch = movePatch(selected, dragBy);
      if (patch.length > 0) void send(patch, `Moved ${Math.round(Math.hypot(dragBy[0], dragBy[1]))} m.`);
      else setDragBy(null);
    } else setDragBy(null);
  };

  const undo = () => {
    const previous = history.current.pop();
    if (!previous) return;
    void send([{ op: 'replace', path: '/district', value: previous.district }, ...previous.origins.map((origin, i) => ({ op: 'replace', path: `/buildings/${i}/origin`, value: origin }))], 'Undone.', true);
  };

  const isSel = (kind: NonNullable<Selection>['kind'], index: number) => selected?.kind === kind && selected.index === index;
  const offset = (kind: NonNullable<Selection>['kind'], index: number) => {
    if (!dragBy || !selected) return undefined;
    const moves = isSel(kind, index) || (selected.kind === 'building' && kind === 'plot' && area.parcels[index]?.buildingId === data.buildings[selected.index]?.buildingId) || (selected.kind === 'plot' && kind === 'building' && data.buildings[index]?.buildingId === area.parcels[selected.index]?.buildingId);
    return moves ? `translate(${dragBy[0]} ${-dragBy[1]})` : undefined;
  };
  const hairline = { vectorEffect: 'non-scaling-stroke' as const };

  return (
    <div className="area-editor">
      <div className="area-toolbar" role="toolbar" aria-label="Area tools">
        <div className="segmented" role="group" aria-label="What a click does">
        <button aria-pressed={tool === 'select'} onClick={() => { setTool('select'); setDrawing([]); }} title="Choose, drag to move, drag the empty ground to pan">Select</button>
        <button aria-pressed={tool === 'plot'} onClick={() => { setTool('plot'); setSelected(null); setDrawing([]); }} title="Click each corner; double-click to finish">Draw plot</button>
        <button aria-pressed={tool === 'road'} onClick={() => { setTool('road'); setSelected(null); setDrawing([]); }} title="Click along the road; double-click to finish">Draw road</button>
        </div>
        <button className="button" aria-pressed={adding} onClick={() => { setAdding((on) => !on); setPlacing(null); setTool('select'); setDrawing([]); }} title="Trees, garden things and your own 3D models, placed outdoors">Add items</button>
        <span className="spacer" />
        <button className="button" onClick={() => zoom(0.7)} aria-label="Zoom in">+</button>
        <button className="button" onClick={() => zoom(1 / 0.7)} aria-label="Zoom out">−</button>
        <button className="button" disabled={busy || history.current.length === 0} onClick={undo}>Undo</button>
      </div>
      <div className="area-body">
        <svg
          ref={svg}
          className={`area-map ${tool !== 'select' || placing ? 'drawing' : ''}`}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={(event) => onDown(event)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={() => { setHover(null); setGhost(null); }}
          onDoubleClick={() => tool !== 'select' && finishDrawing()}
          onWheel={(event) => zoom(event.deltaY > 0 ? 1.15 : 1 / 1.15, toArea(event.clientX, event.clientY))}
          onKeyDown={(event) => {
            if (event.key === 'Escape') { setDrawing([]); setPlacing(null); setGhost(null); }
            if (event.key === 'Enter') finishDrawing();
            if ((event.key === 'Delete' || event.key === 'Backspace') && selected) removeSelected();
          }}
          tabIndex={0}
          role="application"
          aria-label={`Map of ${area.name}`}
        >
          <polygon points={flip(area.boundary)} className="area-ground" style={hairline} />
          {area.context?.areas.map((a, i) => <polygon key={`a${i}`} points={flip(a.polygon)} className={`area-${a.kind}`} />)}
          {area.parcels.map((p, i) => (
            <polygon key={p.parcelId} points={flip(p.polygon)} fill={ZONE_FILL[p.zone] ?? '#ddd'} className={`area-plot ${isSel('plot', i) ? 'chosen' : ''}`} style={hairline} transform={offset('plot', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'plot', index: i })}>
              <title>{p.name ?? p.parcelId}</title>
            </polygon>
          ))}
          {area.rails.map((r, i) => (
            <polyline key={r.railId} points={flip(r.centerline)} className={`area-rail ${r.level ?? 'ground'} ${isSel('rail', i) ? 'chosen' : ''}`} strokeWidth={r.tracks * 4 + 2} transform={offset('rail', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'rail', index: i })}>
              <title>{r.name ?? r.railId}</title>
            </polyline>
          ))}
          {area.roads.map((r, i) => (
            <polyline key={r.roadId} points={flip(r.centerline)} className={`area-road ${isSel('road', i) ? 'chosen' : ''}`} strokeWidth={r.width} transform={offset('road', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'road', index: i })}>
              <title>{r.name ?? r.roadId}</title>
            </polyline>
          ))}
          {area.context?.buildings.map((b, i) => (
            <polygon key={`e${i}`} points={flip(b.outline)} className={`area-existing ${isSel('existing', i) ? 'chosen' : ''}`} style={hairline} transform={offset('existing', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'existing', index: i })}>
              <title>{b.name ?? `Existing building, ${Math.round(b.height)} m`}</title>
            </polygon>
          ))}
          {data.buildings.map((b) =>
            b.outline ? (
              <polygon key={b.buildingId} points={flip(b.outline)} className={`area-designed ${isSel('building', b.index) ? 'chosen' : ''}`} style={hairline} transform={offset('building', b.index)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'building', index: b.index })}>
                <title>{b.name}</title>
              </polygon>
            ) : null,
          )}
          {area.objects?.map((o, i) =>
            Array.isArray(o.at) ? (
              <circle key={o.placeId} cx={o.at[0]} cy={-o.at[1]} r={Math.max(1.5, view.w / 250)} className={`area-object ${isSel('object', i) ? 'chosen' : ''}`} transform={offset('object', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'object', index: i })}>
                <title>{o.defId}</title>
              </circle>
            ) : null,
          )}
          {area.items?.map((item, i) => (
            <g key={item.itemId} className={`area-item ${isSel('item', i) ? 'chosen' : ''}`} transform={offset('item', i)} onPointerDown={(e) => onDown(e as unknown as ReactPointerEvent<SVGSVGElement>, { kind: 'item', index: i })}>
              <title>{item.name}</title>
              <circle cx={item.at[0]} cy={-item.at[1]} r={view.w / 90} />
              <polygon points={flip(outlineOf(item))} style={hairline} />
            </g>
          ))}
          {placing && ghost && (
            <g className="area-item ghost">
              <circle cx={ghost[0]} cy={-ghost[1]} r={view.w / 90} />
              <polygon points={flip(cornersOf(ghost, 0, placing.size[0], placing.size[2]))} style={hairline} />
            </g>
          )}
          {drawing.length > 0 && (
            <polyline points={flip(hover ? [...drawing, hover] : drawing)} className={`area-draft ${tool}`} strokeWidth={tool === 'road' ? 12 : undefined} style={tool === 'plot' ? hairline : undefined} />
          )}
        </svg>
        <div className="area-side">
        {!adding && list}
        <AreaPanel
          area={area}
          buildings={data.buildings}
          selected={selected}
          busy={busy}
          onChange={(patch, note) => void send(patch, note)}
          onItem={sendItem}
          onRemove={removeSelected}
        />
        {adding && (
          <FurniturePanel
            title="Add items"
            outdoors
            placing={placing}
            uploads={uploads}
            coded={[]}
            onHold={(item) => { setPlacing(item); if (item && matchMedia('(max-width: 760px)').matches) svg.current?.scrollIntoView({ block: 'nearest' }); setSelected(null); if (item) setSaved(`Drag ${item.name.toLowerCase()} on to the map, or click where it goes.`); }}
            onPut={(item) => put(item, [round(view.x + view.w / 2), round(-(view.y + view.h / 2))])}
            onUpload={(file) => void upload(file)}
            onClose={() => { setAdding(false); setPlacing(null); setGhost(null); }}
          />
        )}
        {adding && (
          <button type="button" className="button" onClick={() => askAssistant('Make this and place it on the map (say what it is, and by which road or plot): ')}>
            Ask for something else
          </button>
        )}
        </div>
      </div>
      <div className="area-status" role="status">
        {busy ? 'Checking and saving…' : problem ? <span className="bad">{problem.message}{problem.hint ? ` ${problem.hint}` : ''}</span> : saved}
        {!busy && !problem && !saved && (tool === 'select' ? 'Click a road, plot or building to choose it; drag to move it. Drag the ground to pan, scroll to zoom.' : 'Click to add points. Double-click or press Enter to finish, Esc to cancel.')}
        {data.issues.length > 0 && <span className="bad"> {data.issues[0]!.message}</span>}
      </div>
    </div>
  );
}

/** The details of what is chosen, or of the area itself when nothing is. */
function AreaPanel({
  area,
  buildings,
  selected,
  busy,
  onChange,
  onItem,
  onRemove,
}: {
  area: Area;
  buildings: DesignedBuilding[];
  selected: Selection;
  busy: boolean;
  onChange: (patch: unknown[], note: string) => void;
  onItem: (edit: ItemEdit, note: string) => void;
  onRemove: () => void;
}) {
  const field = (label: string, input: ReactNode) => (
    <label className="area-field">
      <span className="muted small">{label}</span>
      {input}
    </label>
  );
  const text = (value: string, path: string, note: string) => (
    <input key={`${path}:${value}`} defaultValue={value} disabled={busy} onBlur={(e) => e.target.value.trim() && e.target.value !== value && onChange([{ op: 'add', path, value: e.target.value.trim() }], note)} />
  );
  const number = (value: number | undefined, path: string, note: string, min: number, max: number, step = 1, wrap: (n: number) => unknown = (n) => n) => (
    <input
      key={`${path}:${value}`}
      type="number"
      min={min}
      max={max}
      step={step}
      defaultValue={value}
      disabled={busy}
      onBlur={(e) => {
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(n) && n !== value) onChange([{ op: 'add', path, value: wrap(n) }], note);
      }}
    />
  );
  const choice = (value: string, options: string[], path: string, note: string) => (
    <select value={value} disabled={busy} onChange={(e) => onChange([{ op: 'add', path, value: e.target.value }], note)}>
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
  const remove = (
    <button className="button" disabled={busy} onClick={onRemove}>
      Remove
    </button>
  );

  if (!selected) {
    return (
      <aside className="area-panel">
        <h3>{area.name}</h3>
        {field('Name', text(area.name, '/district/name', 'Renamed.'))}
        {field('Size', choice(area.scale ?? 'neighbourhood', SCALES, '/district/scale', 'Size changed.'))}
        <p className="muted small">
          {area.roads.length} roads · {area.rails.length} rail lines · {area.parcels.length} {area.parcels.length === 1 ? 'plot' : 'plots'} · {area.context?.buildings.length ?? 0} existing buildings · {buildings.length} designed
        </p>
      </aside>
    );
  }
  const { kind, index } = selected;
  if (kind === 'road') {
    const r = area.roads[index]!;
    const at = `/district/roads/${index}`;
    return (
      <aside className="area-panel">
        <h3>Road</h3>
        {field('Name', text(r.name ?? r.roadId, `${at}/name`, 'Road renamed.'))}
        {field('Kind', choice(r.kind, ['highway', 'avenue', 'street', 'lane'], `${at}/kind`, 'Road changed.'))}
        {field('Width, kerb to kerb (m)', number(r.width, `${at}/width`, 'Road width changed.', 3, 80, 0.5))}
        {field('Lanes', number(r.lanes ?? 2, `${at}/lanes`, 'Lanes changed.', 1, 12))}
        {remove}
      </aside>
    );
  }
  if (kind === 'rail') {
    const r = area.rails[index]!;
    const at = `/district/rails/${index}`;
    return (
      <aside className="area-panel">
        <h3>Rail line</h3>
        {field('Name', text(r.name ?? r.railId, `${at}/name`, 'Line renamed.'))}
        {field('Kind', choice(r.kind, ['rail', 'metro', 'tram'], `${at}/kind`, 'Line changed.'))}
        {field('Level', choice(r.level ?? 'ground', ['ground', 'elevated', 'underground'], `${at}/level`, 'Line level changed.'))}
        {field('Tracks', number(r.tracks, `${at}/tracks`, 'Tracks changed.', 1, 4))}
        {remove}
      </aside>
    );
  }
  if (kind === 'plot') {
    const p = area.parcels[index]!;
    const at = `/district/parcels/${index}`;
    const building = buildings.find((b) => b.buildingId === p.buildingId);
    return (
      <aside className="area-panel">
        <h3>Plot</h3>
        {field('Name', text(p.name ?? p.parcelId, `${at}/name`, 'Plot renamed.'))}
        {field('Use', choice(p.zone, ZONES, `${at}/zone`, 'Use changed.'))}
        {building ? (
          <p className="small">Holds the designed building {building.name}. Dragging the plot moves it too.</p>
        ) : (
          p.zone !== 'park' && (
            <>
              {field('Planned floors', number(p.massing?.floors, `${at}/massing`, 'Floors changed.', 1, 200, 1, (floors) => ({ ...(p.massing ?? { coverage: 0.4 }), floors: Math.round(floors) })))}
              <p className="muted small">Planned floors are a massing block until a building is designed here.</p>
              <button type="button" className="button" onClick={() => askAssistant(`Add a building on plot ${p.name && p.name !== p.parcelId ? `"${p.name}" (${p.parcelId})` : p.parcelId}: `)}>
                Design a building here
              </button>
            </>
          )
        )}
        {remove}
      </aside>
    );
  }
  if (kind === 'existing') {
    const b = area.context!.buildings[index]!;
    return (
      <aside className="area-panel">
        <h3>{b.name ?? 'Existing building'}</h3>
        {field('Height (m)', number(Math.round(b.height * 10) / 10, `/district/context/buildings/${index}/height`, 'Height changed.', 1, 500, 0.5))}
        <p className="muted small">From {area.context!.source}{b.estimated ? '; its height was estimated' : ''}.</p>
        <button type="button" className="button" onClick={() => askAssistant(`Replace the building at ${middleOf(b.outline).map((n) => Math.round(n)).join(', ')} on the map with: `)}>
          Replace with my own
        </button>
        {remove}
      </aside>
    );
  }
  if (kind === 'item') {
    const item = area.items?.[index];
    if (!item) return null;
    const { itemId } = item;
    const turned = (by: number) => onItem({ type: 'setItem', itemId, turn: round((item.turn + by) % (Math.PI * 2)) }, 'Turned.');
    const sized = (side: 0 | 1 | 2, to: number) => {
      const scale = [...item.scale] as OutdoorItem['scale'];
      scale[side] = Math.max(0.1, Math.min(20, to / item.size[side]));
      onItem({ type: 'setItem', itemId, scale }, 'Size changed.');
    };
    return (
      <aside className="area-panel">
        <h3>{item.name}</h3>
        <div>
          {([['Width', 0], ['Length', 2], ['Height', 1]] as const).map(([label, side]) => (
            <SizeField key={`${label}-${itemId}`} label={label} value={item.size[side] * item.scale[side]} step={0.1} onSave={(to) => sized(side, to)} />
          ))}
        </div>
        <div className="me-buttons">
          <button type="button" className="button" onClick={() => turned(Math.PI / 12)}>Turn 15°</button>
          <button type="button" className="button" onClick={() => turned(Math.PI / 2)}>Turn 90°</button>
          <button type="button" className="button" onClick={() => onItem({ type: 'copyItem', itemId, at: [round(item.at[0] + item.size[0] * item.scale[0] + 0.5), item.at[1]] }, 'Copied.')}>Copy</button>
          <button type="button" className="button" onClick={onRemove}>Remove</button>
        </div>
        <p className="muted small">Drag it on the map to move it. It shows in the 3D model and the walkthrough.</p>
      </aside>
    );
  }
  if (kind === 'object') {
    const object = area.objects![index]!;
    const { at } = object;
    const used = new Set(area.objects!.map((o) => o.placeId));
    return (
      <aside className="area-panel">
        <h3>Object</h3>
        <p className="small">{object.defId.replace(/-/g, ' ')}, made by the assistant.</p>
        <div className="me-buttons">
          <button type="button" className="button" disabled={busy} onClick={() => onChange([{ op: 'add', path: `/district/objects/${index}/rotation`, value: ((object.rotation ?? 0) + 45) % 360 }], 'Turned.')}>Turn 45°</button>
          {Array.isArray(at) && (
            <button type="button" className="button" disabled={busy} onClick={() => onChange([{ op: 'add', path: '/district/objects/-', value: { ...object, placeId: nameOf(object.defId.slice(0, 30), used), at: [at[0] + 3, at[1]] } }], 'Copied.')}>Copy</button>
          )}
          {remove}
        </div>
      </aside>
    );
  }
  const b = buildings[index]!;
  return (
    <aside className="area-panel">
      <h3>{b.name}</h3>
      <p className="small">A designed building. Drag it to move it with its plot.</p>
    </aside>
  );
}

/** What removing a chosen thing changes. A designed building is removed from its own plan, not here. */
function removeOps(selection: NonNullable<Selection>): unknown[] {
  const { kind, index } = selection;
  if (kind === 'road') return [{ op: 'remove', path: `/district/roads/${index}` }];
  if (kind === 'rail') return [{ op: 'remove', path: `/district/rails/${index}` }];
  if (kind === 'plot') return [{ op: 'remove', path: `/district/parcels/${index}` }];
  if (kind === 'existing') return [{ op: 'remove', path: `/district/context/buildings/${index}` }];
  if (kind === 'object') return [{ op: 'remove', path: `/district/objects/${index}` }];
  return [];
}

function inside(p: Point, polygon: readonly Point[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function nearLine(p: Point, line: readonly Point[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1]!;
    const [bx, by] = line[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p[0] - ax - dx * t, p[1] - ay - dy * t));
  }
  return best;
}

const areaOf = (polygon: readonly Point[]) => Math.abs(polygon.reduce((n, [x, y], i) => { const [u, v] = polygon[(i + 1) % polygon.length]!; return n + x * v - u * y; }, 0) / 2);

/**
 * F-175: what a click in the 3D view chose, from where it landed: an object by its own reference,
 * else whatever stands at that spot, the tallest and smallest first, down to the plot under it.
 */
export function resolvePick(data: { area: Area | null; buildings: DesignedBuilding[] }, pick: { at: Point; height: number; specRef?: string }): Selection {
  const area = data.area;
  if (!area) return null;
  const object = pick.specRef?.startsWith('object:') ? (area.objects ?? []).findIndex((o) => o.placeId === pick.specRef!.split(':')[1]) : -1;
  if (object >= 0) return { kind: 'object', index: object };
  // F-272: a placed piece, by its outline on the ground; the smallest where two stand together.
  const item = (area.items ?? [])
    .map((i, index) => ({ index, size: areaOf(outlineOf(i)), hit: inside(pick.at, outlineOf(i)) }))
    .filter((i) => i.hit)
    .sort((a, b) => a.size - b.size)[0];
  if (item && pick.height < area.items![item.index]!.size[1] * area.items![item.index]!.scale[1] + 1) return { kind: 'item', index: item.index };
  const designed = data.buildings.find((b) => b.outline && inside(pick.at, b.outline));
  if (designed) return { kind: 'building', index: designed.index };
  if (pick.height > 0.4) {
    const existing = (area.context?.buildings ?? [])
      .map((b, index) => ({ index, size: areaOf(b.outline), hit: inside(pick.at, b.outline) }))
      .filter((b) => b.hit)
      .sort((a, b) => a.size - b.size)[0];
    if (existing) return { kind: 'existing', index: existing.index };
  }
  const rail = area.rails.findIndex((r) => (r.level ?? 'ground') !== 'underground' && nearLine(pick.at, r.centerline) <= (r.tracks * 4 + 2) / 2);
  if (rail >= 0) return { kind: 'rail', index: rail };
  const road = area.roads.findIndex((r) => nearLine(pick.at, r.centerline) <= r.width / 2);
  if (road >= 0) return { kind: 'road', index: road };
  const plot = area.parcels.findIndex((p) => inside(pick.at, p.polygon));
  if (plot >= 0) return { kind: 'plot', index: plot };
  return null;
}

/**
 * F-175: the details of what was clicked in the 3D view, beside it, to change or remove it there and
 * then: the same checked changes as the area editor's map.
 */
export function PickPanel({
  project,
  version,
  pick,
  onChanged,
  onClose,
  extra,
}: {
  project: Project;
  version: number;
  pick: { at: Point; height: number; specRef?: string };
  onChanged: () => void;
  onClose: () => void;
  /** F-184: more to do with it, such as walking into a designed building from the walkthrough. */
  extra?: ReactNode;
}) {
  const [data, setData] = useState<AreaData | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let live = true;
    api<AreaData>(`/projects/${project.id}/area`)
      .then((result) => live && setData(result))
      .catch((error: Error) => live && setMessage(error.message));
    return () => {
      live = false;
    };
  }, [project.id, version]);
  const selected = data ? resolvePick(data, pick) : null;
  const send = async (change: { patch: unknown[] } | { item: ItemEdit }, note: string) => {
    setBusy(true);
    setMessage('');
    try {
      const result = await api<{ notes: string[] }>(`/projects/${project.id}/area`, change);
      setMessage([note, 'The 3D view is being rebuilt with it.', ...result.notes].join(' '));
      onChanged();
    } catch (error) {
      const failure = error as Error & { hint?: string };
      setMessage(`${failure.message}${failure.hint ? ` ${failure.hint}` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  if (!data?.area) return null;
  return (
    <div className="pick-panel" role="dialog" aria-label="What you clicked">
      <button className="button quiet pick-close" onClick={onClose} aria-label="Close">
        ×
      </button>
      {extra}
      {selected ? (
        <AreaPanel area={data.area} buildings={data.buildings} selected={selected} busy={busy} onChange={(patch, note) => void send({ patch }, note)} onItem={(item, note) => void send({ item }, note)} onRemove={() => void send(selected.kind === 'item' ? { item: { type: 'removeItem', itemId: data.area!.items![selected.index]!.itemId } } : { patch: removeOps(selected) }, 'Removed.')} />
      ) : (
        <p className="small">Nothing to change there. Click a building, road, rail line, plot or object.</p>
      )}
      {message && (
        <p className="small" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
