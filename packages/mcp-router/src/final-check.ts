/**
 * F-288: the last look at a finished project. Its walkthrough is opened once and pictured from outside, along
 * its streets and inside its main rooms, by day and by night. What a picture shows by itself (black, blown
 * out, blank, no lamp lit) is measured without any AI; then, when a model that sees is set up, an art
 * director looks at the whole and names the parts to change. Those are mended, everything is looked at
 * again beside the pictures from before, and the project goes back to how it was if that did not help.
 */
import { createHash } from 'node:crypto';
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Photo } from '@openarch3d/media';
import { beforeAndAfter, bibleText, OutOfBudget } from '@openarch3d/orchestrator';
import { canonicalJson, SpecError, type DesignPart, type ProjectSpec } from '@openarch3d/spec';
import { buildAreaTour } from '@openarch3d/tour/site';
import { z } from 'zod';
import { areaSubject, homeSubject } from './film-plan.js';
import { completeJson } from './llm.js';
import { prompt as promptText } from './prompts/index.js';
import { projectWalk, type ToolContext } from './tools.js';

/** Good enough to hand over. */
const GOOD = 8;
/** The most parts changed after one look. */
const MOST_FIXED = 3;
const NOON = 12.5;
const NIGHT = 21;
/** Pictured first, at noon and at night, before the rest. */
const FIRST = 3;
/** No new picture is begun after this long. */
const PICTURES_MS = 8 * 60_000;
const REPORT = 'final-check.json';
const WEEK = 7 * 24 * 3600;

export const ProjectReviewSchema = z.object({
  score: z.number().min(0).max(10),
  fixes: z.array(z.object({ part: z.string().max(80).nullish(), what: z.string().max(400) })).max(8).default([]),
  better: z.boolean().nullish(),
});
type Review = z.infer<typeof ProjectReviewSchema>;

export interface View {
  label: string;
  shot: string;
  outside: boolean;
}
export interface CheckReport {
  at: string;
  /** The design it looked at, so a later change shows that it is out of date. */
  of: string;
  score?: number;
  /** Seen or measured, and still so. */
  problems: string[];
  /** What the AI would still change, and in which part. */
  fixes: { part?: string; what: string }[];
  /** What was done about it, in words. */
  notes: string[];
  pictures: { label: string; night: boolean; relative: string }[];
}

const versionOf = (project: ProjectSpec) => createHash('sha256').update(canonicalJson(project)).digest('hex').slice(0, 16);
const from = (eye: readonly number[], target: readonly number[]) => `from:${[...eye, ...target].map((n) => Math.round(n * 100) / 100).join(',')}`;
type P3 = readonly [number, number, number];

/** Where the whole is looked at from: outside from two sides, its street, its special things, its main rooms. */
export function viewsOf(project: ProjectSpec, layouts: Layout2D[] | null, shift: readonly [number, number] = [0, 0]): View[] {
  const views: View[] = [];
  const moved = ([x, y, z]: P3): P3 => [x - shift[0], y - shift[1], z];
  const outside = (label: string, eye: P3, target: P3) => views.push({ label, shot: from(moved(eye), moved(target)), outside: true });
  if (project.district) {
    const subject = areaSubject(project);
    outside('The whole place from above', subject.outside.eye, subject.outside.target);
    const start = buildAreaTour(project)?.start;
    if (start) outside('Along the street', [start.x, start.y, 1.75], [start.x - Math.sin(start.yaw) * 30, start.y + Math.cos(start.yaw) * 30, 4.5]);
    // What was asked for by name first, then the parks and gardens made for it.
    const built = (project.design?.parts ?? []).filter((p) => p.kind === 'site' && p.code && p.place);
    const named = (p: DesignPart) => Number(p.partId.startsWith('feature-'));
    for (const part of [...built].sort((a, b) => named(b) - named(a)).slice(0, 4)) {
      const size = Number(part.value?.size) || 45;
      const [x, y] = part.place!.at;
      outside(part.title, [x + size * 0.75, y - size * 1.05, Math.max(1.75, size * 0.22)], [x, y, size * 0.28]);
    }
    for (const place of subject.places.slice(0, 1)) if (place.from) outside(place.label, place.from.eye, place.from.target);
  }
  if (layouts?.some((l) => l.rooms.length > 0)) {
    const subject = homeSubject(layouts);
    if (!project.district) {
      const { eye, target } = subject.outside;
      views.push({ label: 'From outside', shot: from(eye, target), outside: true });
      views.push({ label: 'From the other side', shot: from([2 * target[0] - eye[0], 2 * target[1] - eye[1], eye[2]], target), outside: true });
    }
    // The rooms a visitor looks at first, then the largest.
    const first = ['living', 'lobby', 'reception', 'kitchen', 'bedroom', 'dining', 'bathroom'];
    const type = new Map(layouts.flatMap((l) => l.rooms.map((r) => [r.roomId, first.indexOf(r.type) < 0 ? 99 : first.indexOf(r.type)] as const)));
    const rooms = [...subject.places].sort((a, b) => type.get(a.id)! - type.get(b.id)!);
    const kinds = new Set<number>();
    const one = rooms.filter((r) => !kinds.has(type.get(r.id)!) && kinds.add(type.get(r.id)!));
    for (const room of one.slice(0, project.district ? 2 : 4)) views.push({ label: room.label, shot: room.roomId!, outside: false });
  }
  return views;
}

/** What a picture shows by itself, with no one to judge it. */
export function measured(views: readonly View[], day: readonly (Photo | undefined)[], night: readonly (Photo | undefined)[]): string[] {
  const out: string[] = [];
  views.forEach((view, i) => {
    const [d, n] = [day[i]?.look, night[i]?.look];
    if (d) {
      if (d.spread < 6) out.push(`"${view.label}" shows almost nothing but one colour by day: something stands right in front, or nothing is there.`);
      else if (d.mean < 30 || d.black >= 0.6) out.push(`"${view.label}" is dark by day.`);
      if (d.white >= 0.4) out.push(`"${view.label}" is ${Math.round(d.white * 100)}% blown out to white by day: something in it glows too strongly.`);
    }
    if (n) {
      if (n.mean < (view.outside ? 6 : 14)) out.push(`"${view.label}" is almost black at night: no lamp or lit window reaches it.`);
      if (view.outside && d && d.mean > 60 && n.mean > d.mean * 0.92) out.push(`"${view.label}" is as bright at night as by day: something in it glows.`);
    }
  });
  return out;
}

/** What the plan says is unfinished, before any picture. */
export function unfinished(project: ProjectSpec): string[] {
  const parts = project.design?.parts ?? [];
  const out = parts.filter((p) => p.fallback).map((p) => `${p.title} is a plain stand-in: redo it.`);
  const placed = parts.filter((p) => p.partId.startsWith('feature-') && p.code && p.place);
  placed.forEach((a, i) => {
    for (const b of placed.slice(i + 1)) {
      const apart = Math.hypot(a.place!.at[0] - b.place!.at[0], a.place!.at[1] - b.place!.at[1]);
      if (apart < ((Number(a.value?.size) || 0) + (Number(b.value?.size) || 0)) * 0.45) out.push(`${a.title} and ${b.title} stand in each other's way.`);
    }
  });
  return out;
}

export interface CheckOptions {
  /** What the person asked for. */
  brief: string;
  references?: string[];
  /** Take one model call, or throw. Left out, no AI looks. */
  call?: () => void;
  /** Whether a change to a part and another look can be paid for. */
  spare?: () => boolean;
  /** Mend one part as told; it is saved in the project. Left out, nothing is changed. */
  redo?: (partId: string, instruction: string) => Promise<void>;
  step?: (what: string) => void;
}

interface Look {
  project: ProjectSpec;
  views: View[];
  /** One for each view, where there was time for it. */
  day: (Photo | undefined)[];
  night: (Photo | undefined)[];
  problems: string[];
}

const dataUrl = (photo: Photo) => `data:image/jpeg;base64,${Buffer.from(photo.jpeg).toString('base64')}`;
const REDOABLE = new Set<DesignPart['kind']>(['room', 'site', 'street', 'interior', 'exterior']);

export async function finalCheck(ctx: ToolContext, specId: string, opts: CheckOptions): Promise<CheckReport> {
  const stored = async () => {
    const found = await ctx.specs.getProject(ctx.orgId, specId);
    if (!found) throw new SpecError('SPEC_INVALID', `No project "${specId}".`);
    return found;
  };
  const look = async (): Promise<Look> => {
    const { spec: project } = await stored();
    const problems = unfinished(project);
    if (!ctx.media) return { project, views: [], day: [], night: [], problems: [...problems, 'It was not looked at: this server has no Chrome to take pictures with.'] };
    try {
      const walk = await projectWalk(ctx, specId);
      const views = viewsOf(project, walk.layouts, walk.shift);
      // The views that say most come first, by day and by night, so a slow server still sees both.
      const order = [views.slice(0, FIRST), views.slice(FIRST)].flatMap((some) => [NOON, NIGHT].flatMap((hour) => some.map((view) => ({ view, hour }))));
      const photos = await ctx.media.photos(walk.html, order.map(({ view, hour }) => ({ label: view.label, shot: view.shot, hour })), { width: 960, height: 600, within: PICTURES_MS });
      const taken = (hour: number) => views.map((view) => photos[order.findIndex((o) => o.view === view && o.hour === hour)]);
      const [day, night] = [taken(NOON), taken(NIGHT)];
      if (photos.length < order.length) problems.push(`Only ${photos.length} of ${order.length} pictures were taken: this server draws slowly.`);
      return { project, views, day, night, problems: [...problems, ...measured(views, day, night)] };
    } catch (error) {
      return { project, views: [], day: [], night: [], problems: [...problems, `The walkthrough could not be pictured: ${(error as Error).message.slice(0, 200)}`] };
    }
  };
  const judge = async (now: Look, before?: { look: Look; review: Review }): Promise<Review | null> => {
    if (!opts.call || now.views.length === 0) return null;
    opts.call();
    const parts = (now.project.design?.parts ?? []).filter((p) => REDOABLE.has(p.kind));
    // Every view by day, then as many by night as a look can hold; from outside first, where night matters most.
    const nights = now.views.map((v, i) => ({ v, photo: now.night[i] })).filter((n) => n.photo).sort((a, b) => Number(b.v.outside) - Number(a.v.outside)).slice(0, 4);
    const shown = [...now.views.map((v, i) => ({ name: `${v.label}, by day`, photo: now.day[i] })), ...nights.map((n) => ({ name: `${n.v.label}, at night`, photo: n.photo }))].filter((s) => s.photo);
    const earlier = before?.look.day[0];
    const list = `The pictures: ${shown.map((s, i) => `${i + 1}. ${s.name}`).join('; ')}.`;
    const user = [
      `Asked for: ${opts.brief || now.project.metadata.brief || now.project.design?.title || 'a finished home'}`.slice(0, 3000),
      now.project.design?.bible ? bibleText(now.project.design.bible) : '',
      `The parts that can be changed, by id: ${parts.map((p) => `${p.partId} (${p.title})`).join(', ').slice(0, 3000) || 'none'}.`,
      now.problems.length ? `Measured in the pictures: ${now.problems.slice(0, 8).join(' ')}` : '',
      beforeAndAfter(list, earlier ? before!.review.fixes.map((f) => f.what) : null, shown.length),
    ].filter(Boolean).join('\n');
    const images = [...shown.map((s) => dataUrl(s.photo!)), ...(earlier ? [dataUrl(earlier)] : []), ...(opts.references ?? []).slice(0, 2)];
    return completeJson(ctx.llm, ProjectReviewSchema, { system: promptText('project-review'), user, images, maxTokens: 4000 });
  };

  opts.step?.('Taking pictures of the whole, by day and by night');
  const notes: string[] = [];
  let best = await look();
  let review: Review | null = null;
  try {
    opts.step?.('Looking them over');
    review = await judge(best);
  } catch (error) {
    if (!(error instanceof OutOfBudget)) notes.push(`No AI judged it: ${(error as Error).message.slice(0, 160)}`);
  }
  if (review && review.score < GOOD && opts.redo && (opts.spare?.() ?? true)) {
    const ids = new Set((best.project.design?.parts ?? []).filter((p) => REDOABLE.has(p.kind)).map((p) => p.partId));
    const wanted = new Map<string, string[]>();
    for (const { part, what } of review.fixes) if (part && ids.has(part)) wanted.set(part, [...(wanted.get(part) ?? []), what]);
    const kept = await stored();
    const changed: string[] = [];
    for (const [part, what] of [...wanted].slice(0, MOST_FIXED)) {
      if (!(opts.spare?.() ?? true)) break;
      const title = best.project.design!.parts.find((p) => p.partId === part)!.title;
      opts.step?.(`Improving ${title}`);
      try {
        await opts.redo(part, what.join('; ').slice(0, 1000));
        changed.push(title);
      } catch (error) {
        notes.push(`${title} could not be improved: ${(error as Error).message.slice(0, 160)}`);
      }
    }
    if (changed.length > 0) {
      opts.step?.('Looking at the whole again');
      const mine = versionOf((await stored()).spec);
      const again = await look();
      let second: Review | null = null;
      try {
        second = await judge(again, { look: best, review });
      } catch (error) {
        if (!(error instanceof OutOfBudget)) notes.push(`The change was not judged: ${(error as Error).message.slice(0, 160)}`);
      }
      const worse = again.views.length < best.views.length || (second !== null && (second.better === false || (second.better !== true && second.score < review.score)));
      // Put back only what this check itself changed; someone may have been at work meanwhile.
      if (worse && versionOf((await stored()).spec) === mine) {
        await ctx.specs.putProject(ctx.orgId, kept, 'Final check: the version before was better');
        notes.push(`${changed.join(', ')} ${changed.length === 1 ? 'was' : 'were'} changed, but the whole looked worse, so the version before is back.`);
      } else {
        notes.push(`Scored ${review.score}/10 as a whole, then ${changed.join(', ')} ${changed.length === 1 ? 'was' : 'were'} improved${second ? `: now ${second.score}/10` : ''}.`);
        best = again;
        review = second ?? { ...review, fixes: review.fixes.filter((f) => !f.part || !wanted.has(f.part)) };
      }
    }
  }
  const save = (photo: Photo, night: boolean) => ({ label: photo.label, night, relative: ctx.artifacts.put(ctx.orgId, specId, 'final-check.jpg', photo.jpeg, WEEK).relative });
  const report: CheckReport = {
    at: ctx.now().toISOString(),
    of: versionOf((await stored()).spec),
    ...(review ? { score: review.score } : {}),
    problems: best.problems.slice(0, 20),
    fixes: (review?.fixes ?? []).map((f) => ({ ...(f.part ? { part: f.part } : {}), what: f.what })),
    notes,
    pictures: [...best.day.flatMap((p) => (p ? [save(p, false)] : [])), ...best.night.flatMap((p) => (p ? [save(p, true)] : []))],
  };
  ctx.artifacts.put(ctx.orgId, specId, REPORT, JSON.stringify(report), WEEK);
  return report;
}

/** The last check of a project, with links to its pictures, and whether the design has changed since. */
export async function lastCheck(ctx: Pick<ToolContext, 'orgId' | 'specs' | 'artifacts'>, specId: string): Promise<(Omit<CheckReport, 'pictures' | 'of'> & { stale: boolean; pictures: { label: string; night: boolean; url: string }[] }) | null> {
  const file = ctx.artifacts.list(ctx.orgId, specId).find((name) => name.endsWith(`-${REPORT}`));
  const data = file ? ctx.artifacts.read(ctx.orgId, `org/${ctx.orgId}/${specId}/${file}`) : null;
  const project = data ? (await ctx.specs.getProject(ctx.orgId, specId))?.spec : undefined;
  if (!data || !project) return null;
  const { of, pictures, ...rest } = JSON.parse(data.toString('utf8')) as CheckReport;
  return { ...rest, stale: of !== versionOf(project), pictures: pictures.map(({ relative, ...p }) => ({ ...p, url: ctx.artifacts.signedUrl(relative, WEEK).url })) };
}
