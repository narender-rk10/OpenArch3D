import type { BuildingSpec } from '@openarch3d/spec';
import type { VideoAspect } from './engine.js';

/** F-062: the kinds of video that can be made, by id. An `ad` is cut from short shots rather than walked. */
export const VIDEO_TEMPLATES = {
  walkthrough: { label: 'Walkthrough at walking pace' },
  highlights: { label: 'Quick tour of about 15 seconds', durationS: 15 },
  'ad-15': { label: 'Advert of 15 seconds: a view from above, the best rooms, the facts and a call to action', durationS: 15, ad: true },
  'ad-30': { label: 'Advert of 30 seconds, with more rooms', durationS: 30, ad: true },
} as const;

export type VideoTemplateId = keyof typeof VIDEO_TEMPLATES;

export const isAdTemplate = (id: string): boolean => Boolean((VIDEO_TEMPLATES as Record<string, { ad?: boolean }>)[id]?.ad);

/** Share of the frame that each platform covers with its own buttons and captions. Text stays clear of it. */
export const SAFE_MARGINS: Record<VideoAspect, { top: number; bottom: number; side: number }> = {
  '16:9': { top: 0.05, bottom: 0.05, side: 0.03 },
  // Reels, Shorts and Stories put the account name on top, and the caption and buttons below and at the side.
  '9:16': { top: 0.14, bottom: 0.2, side: 0.08 },
  '1:1': { top: 0.05, bottom: 0.08, side: 0.04 },
};

/** A stretch of a finished video, as the recorder saw it. */
export interface VideoSegment {
  from: number;
  to: number;
  kind: 'title' | 'room' | 'facts' | 'closing';
  label?: string;
}

export interface VideoManifest {
  specId: string;
  templateId: string;
  aspect: VideoAspect;
  seconds: number;
  segments: (VideoSegment & { specField: string })[];
}

/** Say which part of the spec each stretch of the video shows. */
export function buildVideoManifest(segments: VideoSegment[], spec: BuildingSpec, templateId: string, aspect: VideoAspect): VideoManifest {
  const specField = (segment: VideoSegment): string => {
    if (segment.kind === 'title') return 'metadata.brief';
    if (segment.kind === 'closing') return 'metadata';
    // The numbers on screen are measured from the walls, so they come from the levels.
    if (segment.kind === 'facts') return 'levels';
    const index = spec.program.rooms.findIndex((room) => room.label === segment.label);
    return index >= 0 ? `program.rooms[${index}]` : 'levels';
  };
  return {
    specId: spec.specId,
    templateId,
    aspect,
    seconds: segments.at(-1)?.to ?? 0,
    segments: segments.map((segment) => ({ ...segment, specField: specField(segment) })),
  };
}

export type AdCamera = { kind: 'room'; roomId: string } | { kind: 'orbit'; levelId: string; turn?: number };

/** One shot of an advert, as the recorder takes it. */
export interface AdShot {
  shot: AdCamera;
  seconds: number;
  kind: 'title' | 'room' | 'facts';
  label?: string;
}

export interface AdPlan {
  shots: AdShot[];
  closingSeconds: number;
  seconds: number;
}

export interface AdLevel {
  levelId: string;
  /** `areaM2` puts the larger of two rooms of a kind first, such as the main bedroom. */
  rooms: { roomId: string; type: string; label: string; areaM2?: number }[];
}

/** The rooms that sell a home, best first. A second and third bedroom come after the rest. */
const SHOT_ORDER = ['living', 'kitchen', 'bedroom', 'dining', 'study', 'office', 'reception', 'meeting'];
const NOT_WORTH_A_SHOT = new Set(['corridor', 'stair', 'utility', 'store', 'storage', 'lift', 'shaft', 'parking', 'garage']);
/** A shot shorter than this flickers past, and one longer than this drags. */
const SHORTEST_ROOM = 1.8;
const LONGEST_ROOM = 4;
/** Radians round from the opening view, so the facts show a home of one floor from another side. */
const FACTS_TURN = Math.PI * 0.6;

/**
 * Cut an advert of about `seconds` from a plan: a turn around the home from above under the headline,
 * the best rooms, the plan's facts, and a closing card. A home with few rooms gives a shorter advert
 * rather than lingering. @deterministic
 */
export function planAd(levels: AdLevel[], seconds: number): AdPlan {
  if (levels.length === 0) throw new Error('A plan with no levels cannot be filmed.');
  const total = Math.max(10, Math.min(60, seconds));
  const short = total <= 20;
  const hook = short ? 3 : 4;
  const factsSeconds = short ? 2.5 : 4;
  const closingSeconds = short ? 3.5 : 4.5;
  const target = short ? 2 : 2.75;

  const rooms = levels.flatMap((level) => level.rooms.map((room) => ({ ...room, levelId: level.levelId }))).sort((a, b) => (b.areaM2 ?? 0) - (a.areaM2 ?? 0));
  const rank = (type: string) => (SHOT_ORDER.includes(type) ? SHOT_ORDER.indexOf(type) : type === 'bathroom' ? SHOT_ORDER.length + 1 : SHOT_ORDER.length);
  const first = SHOT_ORDER.flatMap((type) => rooms.filter((room) => room.type === type).slice(0, 1));
  const rest = rooms.filter((room) => !first.includes(room) && !NOT_WORTH_A_SHOT.has(room.type)).sort((a, b) => rank(a.type) - rank(b.type));
  const ranked = [...first, ...rest];

  const ground = levels[0]!;
  const top = levels.at(-1)!;
  const shots: AdShot[] = [{ shot: { kind: 'orbit', levelId: ground.levelId }, seconds: hook, kind: 'title' }];
  const forRooms = total - hook - factsSeconds - closingSeconds;
  const count = Math.min(ranked.length, Math.max(1, Math.floor(forRooms / target)));
  const each = Math.max(SHORTEST_ROOM, Math.min(LONGEST_ROOM, forRooms / Math.max(1, count)));
  for (const room of ranked.slice(0, count)) shots.push({ shot: { kind: 'room', roomId: room.roomId }, seconds: round(each), kind: 'room', label: room.label });
  // The facts sit over the whole home from above: the upper floor, or the same floor from the other side.
  shots.push({ shot: { kind: 'orbit', levelId: top.levelId, ...(levels.length === 1 ? { turn: FACTS_TURN } : {}) }, seconds: factsSeconds, kind: 'facts' });

  return { shots, closingSeconds, seconds: round(shots.reduce((sum, shot) => sum + shot.seconds, 0) + closingSeconds) };
}

const round = (n: number) => Math.round(n * 100) / 100;
