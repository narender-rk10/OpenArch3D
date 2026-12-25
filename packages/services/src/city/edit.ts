/**
 * F-200: changes to a city's utilities, from the toolbox or the chat: move, add or remove a plant, and turn
 * networks on or off. The mains are laid again from the result, so they always follow.
 */
import type { DistrictPlan } from '@openarch3d/compiler-2d';
import { CodeRegionSchema, FACILITY_KINDS, PointSchema, UTILITY_NETWORKS, type Utilities } from '@openarch3d/spec';
import { z } from 'zod';
import { withMapBuildings } from './calc.js';
import { spotOnParcel, spotOnRoad } from './design.js';

export const UtilityEditSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('move'), id: z.string(), at: PointSchema.optional(), parcel: z.string().optional(), road: z.string().optional(), t: z.number().min(0).max(1).optional() }),
  z.object({ op: z.literal('add'), kind: z.enum(FACILITY_KINDS), at: PointSchema.optional(), parcel: z.string().optional(), road: z.string().optional(), t: z.number().min(0).max(1).optional(), name: z.string().max(80).optional() }),
  z.object({ op: z.literal('remove'), id: z.string() }),
  z.object({ op: z.literal('rename'), id: z.string(), name: z.string().min(1).max(80) }),
  z.object({
    op: z.literal('set'),
    networks: z.array(z.enum(UTILITY_NETWORKS)).min(1).optional(),
    rainIntensity: z.number().positive().max(300).optional(),
    annualRain: z.number().positive().max(12000).optional(),
    code: CodeRegionSchema.optional(),
    supply: z.enum(['24x7', 'intermittent']).optional(),
  }),
]);
export type UtilityEdit = z.infer<typeof UtilityEditSchema>;

/** Apply edits in order. Throws, naming the edit, on a plant, plot or road that is not there. */
export function applyUtilityEdits(utilities: Utilities, edits: readonly UtilityEdit[], area: DistrictPlan): Utilities {
  const plan = withMapBuildings(area);
  const next: Utilities = structuredClone(utilities);
  const where = (e: { at?: [number, number] | undefined; parcel?: string | undefined; road?: string | undefined; t?: number | undefined }): [number, number] => {
    if (e.at) return [Math.round(e.at[0] * 10) / 10, Math.round(e.at[1] * 10) / 10];
    if (e.parcel) {
      const at = spotOnParcel(plan, e.parcel);
      if (!at) throw new Error(`There is no plot "${e.parcel}".`);
      return at;
    }
    if (e.road) {
      const at = spotOnRoad(plan, e.road, e.t ?? 0.5);
      if (!at) throw new Error(`There is no road "${e.road}".`);
      return at;
    }
    throw new Error('Say where: at [x, y], a parcel id, or a road id.');
  };
  const find = (id: string) => {
    const f = next.facilities.find((x) => x.facilityId === id);
    if (!f) throw new Error(`There is no plant "${id}". The plants are: ${next.facilities.map((x) => x.facilityId).join(', ') || 'none'}.`);
    return f;
  };
  for (const e of edits) {
    switch (e.op) {
      case 'move':
        find(e.id).at = where(e);
        break;
      case 'add': {
        let n = 1;
        const base = e.kind.replace('_', '-');
        while (next.facilities.some((f) => f.facilityId === `${base}-${n}`)) n++;
        next.facilities.push({ facilityId: `${base}-${n}`, kind: e.kind, at: where(e), ...(e.name ? { name: e.name } : {}) });
        break;
      }
      case 'remove':
        find(e.id);
        next.facilities = next.facilities.filter((f) => f.facilityId !== e.id);
        break;
      case 'rename':
        find(e.id).name = e.name;
        break;
      case 'set':
        if (e.networks) next.networks = [...new Set(e.networks)];
        if (e.rainIntensity) next.rainIntensity = e.rainIntensity;
        if (e.annualRain) next.annualRain = e.annualRain;
        if (e.code) next.code = e.code;
        if (e.supply) next.supply = e.supply;
        break;
    }
  }
  next.source = 'edited';
  return next;
}
