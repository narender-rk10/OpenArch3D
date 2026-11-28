import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { area, areaSchedule, compilePlan, PAPER_MM, planFrame, renderSVG, type Layout2D } from '@openarch3d/compiler-2d';
import { placeFurniture } from '@openarch3d/compiler-3d';
import { accentOf, copyProblems, cropPlanSvg, factLines, isSafeImage, marketingHtml, SOCIAL_SIZE, WORDS, type AdLevel, type AdOptions, type MarketingCopy, type MarketingFacts, type MarketingFormat, type MarketingImages, type MarketingLanguage, type MediaEngine, type PhotoRequest } from '@openarch3d/media';
import { SpecError, type BuildingSpec } from '@openarch3d/spec';
import { z } from 'zod';
import { completeJson, type ImageLlm, type Llm } from './llm.js';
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
  opts: { format: MarketingFormat; copy: MarketingCopy; spec: BuildingSpec; layouts: Layout2D[]; title: string; tourHtml: string; pictures?: StoredPicture[]; extra?: Pick<MarketingFacts, 'places' | 'options'> },
): Promise<{ name: string; bytes: Uint8Array }> {
  const { format, copy, spec, layouts, title, tourHtml, pictures = [] } = opts;
  const facts = { ...marketingFacts(spec, layouts, title), ...opts.extra };
  const problems = copyProblems(copy, facts);
  if (problems.length > 0) throw new SpecError('SPEC_INVALID', problems.join(' '), { hint: 'Correct the wording in the Marketing tab, so the advert matches the plan.' });
  // F-198: an infographic is drawn from the plan's numbers alone, so it needs no pictures.
  if (format === 'infographic') {
    const [width, height] = SOCIAL_SIZE.infographic;
    return { name: 'infographic.png', bytes: await media.png(marketingHtml(format, copy, facts, { rooms: [] }), width, height) };
  }
  const portrait = format === 'social-story';
  const size = portrait ? { width: 1080, height: 1920 } : { width: 1600, height: 1000 };
  const chosen = pictures.map((picture) => ({ label: picture.label, dataUrl: picture.dataUrl }));
  // A social post needs one picture. Longer pieces fill any remaining space from the 3D model.
  const needsModel = chosen.length === 0 || format === 'brochure';
  const photos = needsModel ? await media.photos(tourHtml, photoRequests(layouts), size) : [];
  const fromModel = photos.map((photo) => ({ label: photo.label, dataUrl: dataUrl(photo.jpeg) })).filter((photo) => !chosen.some((picture) => picture.label === photo.label));
  const rooms = [...chosen, ...fromModel];
  const hero = chosen.find((picture) => /living|lounge|hall/i.test(picture.label)) ?? rooms[0];
  const source: MarketingImages['source'] = chosen.length === 0 ? 'model' : pictures.every((picture) => picture.source === 'upload') && fromModel.length === 0 ? 'own' : pictures.some((picture) => picture.source === 'ai') ? 'ai' : 'model';
  const html = marketingHtml(format, copy, facts, { ...(hero ? { hero: hero.dataUrl } : {}), rooms, source });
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

/**
 * The words of a video advert. The numbers come from the compiled plan, the rest from the brief. A call
 * to action is suggested for the kind of advertiser when the user wrote none, and contact details only
 * ever come from the user. @deterministic
 */
export function adText(copy: MarketingCopy, facts: MarketingFacts, title: string): Pick<AdOptions, 'headline' | 'subtitle' | 'facts' | 'closing' | 'notice'> {
  const language: MarketingLanguage = copy.language ?? 'en';
  const words = WORDS[language];
  const brand = copy.businessName || copy.contactName;
  const callToAction = copy.callToAction || (copy.audience ? words.callToAction[copy.audience] : undefined);
  const subtitle = copy.tagline || copy.location;
  return {
    headline: copy.headline || title,
    ...(subtitle ? { subtitle } : {}),
    facts: factLines(facts, language),
    closing: {
      ...(brand ? { brand } : {}),
      ...(isSafeImage(copy.logoDataUrl) ? { logoDataUrl: copy.logoDataUrl } : {}),
      ...(callToAction ? { callToAction } : {}),
      lines: [
        copy.contactName && copy.contactName !== brand ? copy.contactName : undefined,
        copy.phone,
        copy.website || copy.email,
        copy.price,
        copy.registrationNo ? `${words.registration}: ${copy.registrationNo}` : undefined,
      ].filter((line): line is string => Boolean(line)),
      accent: accentOf(copy),
    },
    notice: words.notice,
  };
}

/** The rooms of each level, for planning an advert's shots. */
export const adLevels = (layouts: Layout2D[]): AdLevel[] =>
  layouts.map((layout) => ({ levelId: layout.level.levelId, rooms: layout.rooms.map((room) => ({ roomId: room.roomId, type: room.type, label: room.label, areaM2: area(room.polygon) })) }));

/** A picture the user kept for adverts: made by AI from this plan, a path-traced photo of the model, or uploaded and used as it is. */
export interface StoredPicture {
  source: 'ai' | 'upload' | 'photo';
  label: string;
  dataUrl: string;
}

const STYLE_WORDS: Record<NonNullable<MarketingCopy['style']>, string> = {
  modern: 'clean modern finishes, light oak, soft greys',
  warm: 'warm natural finishes, teak, cotton, terracotta accents',
  luxury: 'refined premium finishes, walnut, natural stone, brass details',
  minimal: 'calm minimal finishes, pale wood, white and off-white',
};

/**
 * The instruction that goes with a view of the 3D model. An advert must not show a home that differs
 * from the plan, so it forbids additions in plain terms. Models do not always obey, so people still check.
 * @deterministic
 */
export function picturePrompt(label: string, copy: Pick<MarketingCopy, 'style' | 'location'>): string {
  return [
    `Turn this rough 3D view of the ${label} of a proposed home into a realistic architectural photograph, with ${STYLE_WORDS[copy.style ?? 'modern']}.`,
    'Keep the camera angle and the room shape exactly the same. Keep every wall, window, door and piece of furniture in the same place and at the same size.',
    'Do not add or remove any wall, window, door, room or piece of furniture. Do not add plants, artwork, decorative objects, ceiling mouldings, window grilles or extra lights.',
    'Through the windows show only soft bright daylight and pale sky, with no garden, buildings or view of any kind.',
    'Change only materials and lighting: real wall paint, real floor and fabric textures, soft natural daylight and gentle shadows. No text, no people.',
  ].join(' ');
}

/**
 * F-180: the instruction for a realistic picture of whatever view the user is looking at, in the
 * walkthrough or the 3D tab: a room, or a building, street or whole area seen from outside. Like an
 * advert picture, it must show the design as it is, so it may change only materials and light.
 * @deterministic
 */
export function realLookPrompt(label: string, outside: boolean, style: MarketingCopy['style'] = 'modern'): string {
  if (!outside) return picturePrompt(label, { style });
  return [
    `Turn this rough 3D view of ${label} into a realistic architectural photograph, as a camera would take it on a clear day.`,
    'Keep the camera angle exactly the same. Keep every building, road, railway, path, tree and open space in the same place, at the same size and the same height.',
    'Do not add or remove any building, floor, road, bridge, track or other structure. Do not add people, cars, signs, text or logos.',
    `Change only materials and light: real facade materials, glass, asphalt, paving, ballast, grass and foliage, with ${STYLE_WORDS[style ?? 'modern']} on the designed buildings, soft natural daylight, real shadows and a natural sky.`,
  ].join(' ');
}

const ROOM_TYPES_FOR_PICTURES =new Set(['living', 'kitchen', 'bedroom', 'dining', 'study', 'office', 'reception', 'meeting', 'bathroom']);

/** Make realistic pictures of the main rooms, each with the 3D view it came from, so they can be compared. */
export async function makePictures(
  media: MediaEngine,
  images: ImageLlm,
  opts: { layouts: Layout2D[]; tourHtml: string; copy: Pick<MarketingCopy, 'style' | 'location'>; onProgress?: (fraction: number) => void },
): Promise<{ made: { label: string; source: Uint8Array; picture: Uint8Array; mime: string }[]; failed: string[] }> {
  const requests = photoRequests(opts.layouts).filter((request) => !request.shot.startsWith('aerial:'));
  const known = new Set(opts.layouts.flatMap((layout) => layout.rooms).filter((room) => ROOM_TYPES_FOR_PICTURES.has(room.type)).map((room) => room.roomId));
  const photos = await media.photos(opts.tourHtml, requests.filter((request) => known.has(request.shot)), { width: 1600, height: 1000 });
  const made: { label: string; source: Uint8Array; picture: Uint8Array; mime: string }[] = [];
  const failed: string[] = [];
  for (const [index, photo] of photos.entries()) {
    try {
      const result = await images.image({ prompt: picturePrompt(photo.label, opts.copy), sourceDataUrl: dataUrl(photo.jpeg) });
      made.push({ label: photo.label, source: photo.jpeg, picture: result.bytes, mime: result.mime });
    } catch {
      failed.push(photo.label);
    }
    opts.onProgress?.((index + 1) / photos.length);
  }
  if (made.length === 0) throw new SpecError('RENDER_FAILED', 'The image model could not make any pictures.', { hint: 'Try again shortly, or upload your own pictures.', retryable: true });
  return { made, failed };
}

const DraftSchema = z.object({
  headline: z.string().max(120),
  tagline: z.string().max(200),
  description: z.string().max(800),
  highlights: z.array(z.string().max(120)).max(6),
});

const LANGUAGE_NAMES = { en: 'English', hi: 'Hindi', mr: 'Marathi' } as const;
const AUDIENCE_NOTES: Record<NonNullable<MarketingCopy['audience']>, string> = {
  builder: 'A builder or seller advertising this home to buyers.',
  architect: 'An architect presenting this design to clients and for their portfolio. Measured, professional, no sales language.',
  homeowner: 'A homeowner sharing the design of their own future home with family. Warm and personal, no sales language.',
};

/** Write advert words from the business brief and the plan's facts, and refuse any that contradict the plan. */
export async function draftCopy(llm: Llm, brief: MarketingCopy, spec: BuildingSpec, layouts: Layout2D[], title: string): Promise<z.infer<typeof DraftSchema>> {
  const facts = marketingFacts(spec, layouts, title);
  const known = {
    bedrooms: facts.bedrooms,
    bathrooms: facts.bathrooms,
    floors: facts.levels,
    totalAreaM2: Math.round(facts.netAreaM2),
    rooms: facts.rooms.map((room) => ({ name: room.label, areaM2: Math.round(room.areaM2 * 10) / 10 })),
  };
  const system = `You write short, honest property advertising in ${LANGUAGE_NAMES[brief.language ?? 'en']}. ${AUDIENCE_NOTES[brief.audience ?? 'builder']}
Use only the facts given. Never invent a price, view, school, transport link, return on investment or award. Do not claim a Vastu or code compliance. Mention the location only as given. Keep numbers exactly as given.`;
  const user = JSON.stringify({
    plan: known,
    business: { name: brief.businessName, location: brief.location, buyer: brief.targetBuyer, goal: brief.goal, mood: brief.style },
    write: 'A headline of at most 8 words, a tagline of at most 12 words, a description of at most 2 sentences, and 3 to 5 highlights of at most 8 words each.',
  });
  let request = user;
  for (let attempt = 0; ; attempt++) {
    const draft = await completeJson(llm, DraftSchema, { system, user: request });
    const problems = copyProblems(draft, facts);
    if (problems.length === 0) return draft;
    if (attempt >= 1) throw new SpecError('SPEC_INVALID', 'The words written did not match the plan.', { hint: 'Try again, or write them yourself.', retryable: true });
    request = `${user}\nYour last answer was wrong: ${problems.join(' ')} Correct it.`;
  }
}
