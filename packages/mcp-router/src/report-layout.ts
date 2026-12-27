/**
 * F-271: the AI chooses what goes in which room for the fire, lighting, solar and low-voltage reports, from
 * the brief and the plan. It answers with room names and choices; the engineering package places, counts and
 * checks. When it does not answer, the layout stays as it was, by the rules alone at first.
 */
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildModel, checkedLayout, LAYOUTS, planInWords, type LayoutKind } from '@openarch3d/engineering';
import type { BuildingSpec } from '@openarch3d/spec';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompts/index.js';

const LAYOUT_MAX_TOKENS = 16_000;
const ABOUT: Record<LayoutKind, string> = { fire: 'fire detectors and extinguishers', lighting: 'lighting', solar: 'solar panels on the roof', lowvoltage: 'data, Wi-Fi, CCTV and security' };

export async function chooseLayout(
  llm: Llm,
  kind: LayoutKind,
  spec: BuildingSpec,
  ask: { brief?: string | undefined; before?: unknown; regionId?: string | undefined },
): Promise<Record<string, unknown>> {
  const layouts = compilePlan(spec);
  const user = [
    `Report: ${ABOUT[kind]}.`,
    ask.regionId ? `Country: ${ask.regionId}.` : '',
    `<brief>\n${ask.brief?.trim() || 'Nothing special was asked. Choose what suits this building and the people in it.'}\n</brief>`,
    ask.before ? `The layout now, to change only as the brief asks:\n${JSON.stringify(ask.before)}` : '',
    `The plan, room by room:\n${planInWords(buildModel(spec, layouts, ask.regionId ?? 'generic'))}`,
  ];
  const answer = await completeJson(llm, LAYOUTS[kind], { system: prompt('layout'), user: user.filter(Boolean).join('\n\n'), maxTokens: LAYOUT_MAX_TOKENS });
  return checkedLayout(answer, layouts);
}
