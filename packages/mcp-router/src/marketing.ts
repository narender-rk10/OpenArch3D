import { defaultFurnishing, localItem } from '@project/assets';
import { area, areaSchedule, compilePlan, PAPER_MM, planFrame, renderSVG, type Layout2D } from '@project/compiler-2d';
import { placeFurniture } from '@project/compiler-3d';
import { cropPlanSvg, marketingHtml, SOCIAL_SIZE, WORDS, type MarketingCopy, type MarketingFacts, type MarketingFormat, type MarketingLanguage, type MediaEngine, type PhotoRequest } from '@project/media';
import type { BuildingSpec } from '@project/spec';
import type { SpecRecord } from './store.js';

/** The part of an A3 sheet a level's drawing fills, with room for its dimension chains. */
export function drawingBounds(layout: Layout2D, MARGIN = 42): number[] {
  const [paperW, paperH] = PAPER_MM.A3;
  const frame = planFrame(layout, 100, { x: 0, y: 0, w: paperW, h: paperH });
  const points = layout.footprint.flat();
  const xs = points.map((p) => frame.X(p[0]));
  const ys = points.map((p) => frame.Y(p[1]));
  const x = Math.max(0, Math.min(...xs) - MARGIN);
  const y = Math.max(0, Math.min(...ys) - MARGIN);
  return [x, y, Math.min(paperW, Math.max(...xs) + MARGIN) - x, Math.min(paperH, Math.max(...ys) + MARGIN) - y].map((n) => Math.round(n * 10) / 10);
}

/** Rooms nobody furnished get the defaults for their type, so pictures and tours do not look empty. */
export function withDefaultFurniture(current: SpecRecord): SpecRecord {
  const furniture = { ...current.furniture };
  for (const layout of compilePlan(current.spec)) {
    for (const room of layout.rooms) {
      if (furniture[room.roomId]) continue;
      const program = current.spec.program.rooms.find((entry) => entry.roomId === room.roomId);
      const ids = [...defaultFurnishing(room.type), ...(program?.includes ?? []).flatMap((type) => defaultFurnishing(type))];
      const unique = [...new Set(ids)].map(localItem);
      if (unique.length === 0) continue;
      furniture[room.roomId] = { levelId: layout.level.levelId, placed: placeFurniture(room, unique, { layout }).placed };
    }
  }
  return { spec: current.spec, furniture };
}

/** Facts for an advert come from the compiled plan. Copy can say many things, but not change these. @deterministic */
export function marketingFacts(spec: BuildingSpec, layouts: Layout2D[], title: string): MarketingFacts {
  const rooms = layouts.flatMap((layout) => layout.rooms);
  return {
    title,
    bedrooms: rooms.filter((room) => room.type === 'bedroom').length,
    bathrooms: rooms.filter((room) => room.type === 'bathroom').length,
    levels: layouts.length,
    netAreaM2: layouts.reduce((sum, layout) => sum + areaSchedule(layout).total, 0),
    rooms: rooms.filter((room) => room.type !== 'corridor').map((room) => ({ label: room.label, areaM2: area(room.polygon) })),
    plans: layouts.map((layout) => ({
      name: layout.level.name,
      // No dimension chains: an advert shows the layout, and the drawing set carries the measurements.
      svg: cropPlanSvg(renderSVG(layout, [], { paperSize: 'A3', scale: 100, theme: 'presentation' }), drawingBounds(layout, 6)),
    })),
  };
}

const PHOTO_ORDER = ['living', 'kitchen', 'bedroom', 'dining', 'bathroom', 'study', 'office', 'reception', 'meeting'];

/** Which pictures to take: a few rooms that show the home best, then each level from above. */
export function photoRequests(layouts: Layout2D[]): PhotoRequest[] {
  const rooms = layouts.flatMap((layout) => layout.rooms);
  const picked = PHOTO_ORDER.flatMap((type) => rooms.filter((room) => room.type === type).slice(0, type === 'bedroom' ? 2 : 1));
  return [
    ...picked.slice(0, 5).map((room) => ({ shot: room.roomId, label: room.label })),
    ...layouts.slice(0, 2).map((layout) => ({ shot: `aerial:${layout.level.levelId}`, label: layout.level.name })),
  ];
}

const dataUrl = (jpeg: Uint8Array) => `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`;

/** Build one marketing file, in a format ready to download. */
export async function renderMarketing(
  media: MediaEngine,
  opts: { format: MarketingFormat; copy: MarketingCopy; spec: BuildingSpec; layouts: Layout2D[]; title: string; tourHtml: string },
): Promise<{ name: string; bytes: Uint8Array }> {
  const { format, copy, spec, layouts, title, tourHtml } = opts;
  const portrait = format === 'social-story';
  const size = portrait ? { width: 1080, height: 1920 } : { width: 1600, height: 1000 };
  const photos = await media.photos(tourHtml, photoRequests(layouts), size);
  const rooms = photos.map((photo) => ({ label: photo.label, dataUrl: dataUrl(photo.jpeg) }));
  const html = marketingHtml(format, copy, marketingFacts(spec, layouts, title), { ...(rooms[0] ? { hero: rooms[0].dataUrl } : {}), rooms });
  if (format === 'social-square' || format === 'social-story') {
    const [width, height] = SOCIAL_SIZE[format];
    return { name: `${format}.png`, bytes: await media.png(html, width, height) };
  }
  return { name: `${format}.pdf`, bytes: await media.pdf(html) };
}

/** The lines a video opens and closes with, in the chosen language. */
export function videoText(copy: MarketingCopy, title: string): { title: string; subtitle?: string; closingLines: string[]; notice: string } {
  const language: MarketingLanguage = copy.language ?? 'en';
  return {
    title: copy.headline || title,
    ...(copy.tagline ? { subtitle: copy.tagline } : {}),
    closingLines: [copy.contactName, copy.phone, copy.website || copy.email, copy.price, copy.registrationNo ? `${WORDS[language].registration}: ${copy.registrationNo}` : undefined].filter((line): line is string => Boolean(line)),
    notice: WORDS[language].notice,
  };
}
