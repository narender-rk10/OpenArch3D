/**
 * F-190: what a buyer is told on a guided showing. For each room, its size in metres and in square
 * feet and one thing worth noticing, worked out from the plan itself, so nothing is claimed that the
 * plan does not show. For the whole home, the facts a welcome screen leads with.
 */
import type { Point } from '@openarch3d/spec';
import type { TourData, TourLevel, TourRoom } from './core.js';

const SQFT_PER_M2 = 10.7639;
/** Rooms a showing walks through but does not stop to present. */
export const PASSAGE_TYPES = new Set(['corridor', 'stair', 'lift', 'shaft']);

/** A polygon's area in square metres. */
export function areaOf(polygon: readonly Point[]): number {
  let twice = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = polygon[i]!;
    const [bx, by] = polygon[(i + 1) % polygon.length]!;
    twice += ax * by - bx * ay;
  }
  return Math.abs(twice) / 2;
}

const round1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** "4.2 × 3.6 m · 15.1 m² · 163 sq ft", or just the area for a room that is not a rectangle. */
export function sizeLine(room: Pick<TourRoom, 'polygon'>): string {
  const area = areaOf(room.polygon);
  const xs = room.polygon.map((p) => p[0]);
  const ys = room.polygon.map((p) => p[1]);
  const [w, d] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const square = `${round1(area)} m² · ${Math.round(area * SQFT_PER_M2).toLocaleString('en-US')} sq ft`;
  // A rectangle's sides say more than its area; an L-shaped room's would mislead.
  return Math.abs(w * d - area) <= area * 0.06 ? `${round1(Math.max(w, d))} × ${round1(Math.min(w, d))} m · ${square}` : square;
}

/** What a room is good for, by its type and size: phrases a listing would use, every one true of the plan. */
const POINTS: Record<string, (area: number) => string> = {
  living: (a) => (a >= 22 ? 'Room for a full sofa set and a corner to read in.' : a >= 15 ? 'Space for a sofa, two chairs and a coffee table.' : 'A snug room to sit and talk.'),
  dining: (a) => (a >= 12 ? 'Seats six round the table, with space to pass behind the chairs.' : 'A table for four, close to the kitchen.'),
  kitchen: (a) => (a >= 12 ? 'Long worktops, with room for two to cook at once.' : 'Everything within a step or two of the hob.'),
  bedroom: (a) => (a >= 14 ? 'Fits a king bed with space for a desk or a dressing table.' : a >= 10 ? 'Fits a queen bed with a wardrobe beside it.' : 'A quiet room for a single bed or a study.'),
  bathroom: () => 'Fitted, with the wet area kept apart.',
  balcony: (a) => (a >= 6 ? 'Space for a table and chairs outside.' : 'A place to step out for air.'),
  study: () => 'A quiet place to work from home.',
  utility: () => 'Keeps the washing out of the kitchen.',
  puja: () => 'A calm corner set apart for prayer.',
  entry: () => 'Where the home starts: room to come in and take off your shoes.',
  lobby: () => 'A welcoming way in, with room to wait.',
  reception: () => 'Where visitors are met, in view of the door.',
  office: (a) => (a >= 12 ? 'Room for two desks and a meeting table.' : 'A quiet room to work in.'),
  meeting: (a) => (a >= 15 ? 'A table for eight, with space for a screen.' : 'A table for four to meet round.'),
  storage: () => 'Storage that keeps the rooms clear.',
  parking: () => 'Covered parking at the door.',
};

/**
 * One thing worth noticing in a room. The home's largest room, and a high ceiling, are said first,
 * because they are what visitors remark on.
 */
export function sellingPoint(room: Pick<TourRoom, 'type' | 'polygon' | 'roomId'>, level: Pick<TourLevel, 'height'>, largestId?: string): string {
  const area = areaOf(room.polygon);
  const point = (POINTS[room.type] ?? (() => 'A room to make your own.'))(area);
  const extras: string[] = [];
  if (room.roomId === largestId) extras.push('The largest room in the home.');
  if (level.height >= 2.95) extras.push(`${round1(level.height)} m from floor to ceiling.`);
  return [...extras, point].slice(0, 2).join(' ');
}

/** The facts a welcome screen leads with: bedrooms, bathrooms, floors and the area of the rooms. */
export function homeFacts(data: Pick<TourData, 'levels'>): string[] {
  const rooms = data.levels.flatMap((level) => level.rooms);
  // A building of many flats is presented by its first one.
  const unit = rooms.find((room) => room.unit)?.unit;
  const home = unit ? rooms.filter((room) => room.unit === unit) : rooms;
  const count = (type: string) => home.filter((room) => room.type === type).length;
  const area = home.filter((room) => !PASSAGE_TYPES.has(room.type)).reduce((sum, room) => sum + areaOf(room.polygon), 0);
  const floors = new Set(home.map((room) => data.levels.find((level) => level.rooms.includes(room))?.levelId)).size;
  const facts: string[] = [];
  const bedrooms = count('bedroom');
  const bathrooms = count('bathroom');
  if (bedrooms) facts.push(`${bedrooms} bedroom${bedrooms === 1 ? '' : 's'}`);
  if (bathrooms) facts.push(`${bathrooms} bathroom${bathrooms === 1 ? '' : 's'}`);
  if (floors > 1) facts.push(`${floors} floors`);
  if (area > 0) facts.push(`${Math.round(area)} m² · ${Math.round(area * SQFT_PER_M2).toLocaleString('en-US')} sq ft of rooms`);
  return facts;
}

/**
 * The rooms a showing presents, level by level, and in which order. A building of many flats shows
 * one flat on each level, and at most `most` rooms in all, so the showing stays a few minutes long.
 */
export function showingPlan(data: Pick<TourData, 'levels' | 'start'>, most = 12): { level: TourLevel; roomIds: Set<string> }[] {
  const ordered = [...data.levels].sort((a, b) => a.elevation - b.elevation);
  const first = ordered.findIndex((level) => level.levelId === data.start.levelId);
  const levels = first > 0 ? [...ordered.slice(first), ...ordered.slice(0, first)] : ordered;
  const plan: { level: TourLevel; roomIds: Set<string> }[] = [];
  let shown = 0;
  for (const level of levels) {
    if (shown >= most) break;
    const presentable = level.rooms.filter((room) => !PASSAGE_TYPES.has(room.type));
    const unit = presentable.find((room) => room.unit)?.unit;
    const rooms = (unit ? presentable.filter((room) => room.unit === unit) : presentable).slice(0, most - shown);
    if (rooms.length === 0) continue;
    plan.push({ level, roomIds: new Set(rooms.map((room) => room.roomId)) });
    shown += rooms.length;
  }
  return plan;
}

/** A phone number fit for a `tel:` link, or null: digits, with a leading +. */
export function telOf(phone: string | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  return /^\+?\d{6,15}$/.test(digits) ? digits : null;
}

/** An address fit for a `mailto:` link, or null. */
export function mailOf(email: string | undefined): string | null {
  const trimmed = email?.trim() ?? '';
  return /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}$/i.test(trimmed) ? trimmed : null;
}
