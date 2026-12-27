/**
 * Every prompt the studio sends to the AI, in one list. Each has guidance (the taste, the judgement, the
 * tone) and rules, which the code depends on: the names it reads back, what a script may touch, the line
 * that keeps a brief from giving orders. A JSON answer's shape is added by `completeJson`.
 */
import { prompts as design } from '@openarch3d/orchestrator';
import { SERVICES_GUIDANCE, SERVICES_RULES, UTILITIES_GUIDANCE, UTILITIES_RULES } from '@openarch3d/services';
import { PROJECT_REVIEW_GUIDANCE, PROJECT_REVIEW_RULES, REVIEW_GUIDANCE, REVIEW_RULES, ROOM_GUIDANCE, ROOM_REVIEW_GUIDANCE, ROOM_REVIEW_RULES, ROOM_RULES, STREET_GUIDANCE, STREET_REVIEW_GUIDANCE, STREET_REVIEW_RULES, STREET_RULES, SCENE_GUIDANCE, SCENE_RULES, TOWNSHIP_GUIDANCE, TOWNSHIP_REVIEW_GUIDANCE } from '@openarch3d/tour/scene-code';
import { CHAT_GUIDANCE, CHAT_RULES } from './chat.js';
import { LAYOUT_GUIDANCE, LAYOUT_RULES, SERVICE_RULES_GUIDANCE, SERVICE_RULES_RULES } from './engineering.js';
import { FILM_GUIDANCE, FILM_RULES } from './film.js';
import * as plan from './plan.js';

export interface PromptEntry {
  id: string;
  /** When it is sent, in a sentence. */
  about: string;
  guidance: string;
  /** Sent after the guidance. */
  rules?: string;
}

export const PROMPTS: readonly PromptEntry[] = [
  { id: 'chat', about: 'Sent with every chat message, before the project facts.', guidance: CHAT_GUIDANCE, rules: CHAT_RULES },
  { id: 'brief', about: 'When a brief, a sketch or a plan photo is turned into a list of rooms (parse_brief).', guidance: plan.BRIEF_GUIDANCE, rules: plan.BRIEF_RULES },
  { id: 'fix', about: 'When a plan fails its checks and the AI proposes the smallest change.', guidance: plan.FIX_GUIDANCE, rules: plan.FIX_RULES },
  { id: 'district', about: 'When a brief for a township, campus or city is turned into plots and uses.', guidance: plan.DISTRICT_GUIDANCE, rules: plan.DISTRICT_RULES },
  { id: 'object', about: 'When an object such as a train, kiosk or shelter is made from words or a photo.', guidance: plan.OBJECT_GUIDANCE, rules: plan.OBJECT_RULES },
  { id: 'furnish', about: 'When a room is furnished from the catalogue to suit what you asked.', guidance: plan.FURNISH_GUIDANCE, rules: plan.FURNISH_RULES },
  { id: 'route', about: 'First step of a full design: what size of place, what to make, the style.', guidance: design.ROUTE_GUIDANCE, rules: design.ROUTE_RULES },
  { id: 'bible', about: 'The look every part follows, from the brief and your reference pictures.', guidance: design.BIBLE_GUIDANCE },
  { id: 'interior', about: 'Finishes and furniture for each kind of room. The style bible is added after it.', guidance: design.INTERIOR_GUIDANCE, rules: design.INTERIOR_RULES },
  { id: 'exterior', about: 'Facade and trim colours. The style bible is added after it.', guidance: design.EXTERIOR_GUIDANCE },
  { id: 'critic', about: 'Judges pictures of a made part against your references, and asks for fixes.', guidance: design.CRITIC_GUIDANCE, rules: design.CRITIC_RULES },
  { id: 'copy', about: 'Headline, tagline and features at the end of a design run.', guidance: design.COPY_GUIDANCE, rules: design.COPY_RULES },
  { id: 'scene', about: 'When the AI writes a whole scene, a park or a site in three.js.', guidance: SCENE_GUIDANCE, rules: SCENE_RULES },
  { id: 'room', about: 'When the AI writes one room, furnished in detail, in three.js.', guidance: ROOM_GUIDANCE, rules: ROOM_RULES },
  { id: 'room-review', about: 'The AI looks at a room it wrote, from inside the walkthrough, and says what to improve.', guidance: ROOM_REVIEW_GUIDANCE, rules: ROOM_REVIEW_RULES },
  { id: 'street', about: 'When the AI writes how the buildings of a real place are made, in three.js.', guidance: STREET_GUIDANCE, rules: STREET_RULES },
  { id: 'street-review', about: 'The AI looks at the place it wrote, from its street and from above, and says what to improve.', guidance: STREET_REVIEW_GUIDANCE, rules: STREET_REVIEW_RULES },
  { id: 'township', about: 'When the AI writes the buildings of a planned township, to match your pictures, in three.js.', guidance: TOWNSHIP_GUIDANCE, rules: STREET_RULES },
  { id: 'township-review', about: 'The AI looks at the township it wrote beside your pictures, and says what to improve.', guidance: TOWNSHIP_REVIEW_GUIDANCE, rules: STREET_REVIEW_RULES },
  { id: 'review', about: 'Judges pictures of a written scene against the request.', guidance: REVIEW_GUIDANCE, rules: REVIEW_RULES },
  { id: 'project-review', about: 'The last look at a finished project: the whole of it, by day and by night, and which parts to change.', guidance: PROJECT_REVIEW_GUIDANCE, rules: PROJECT_REVIEW_RULES },
  { id: 'services', about: 'Where switches, sockets, lights and fixtures go, from your words.', guidance: SERVICES_GUIDANCE, rules: SERVICES_RULES },
  { id: 'layout', about: 'What goes in which room for fire, lighting, solar, and data and security.', guidance: LAYOUT_GUIDANCE, rules: LAYOUT_RULES },
  { id: 'utilities', about: 'Where water, sewage, power and the other plants go.', guidance: UTILITIES_GUIDANCE, rules: UTILITIES_RULES },
  { id: 'film', about: 'Turns what you ask for into the plan of a film: a tour or an advert, its shots, words, light and music.', guidance: FILM_GUIDANCE, rules: FILM_RULES },
  { id: 'country', about: 'Rules and prices of a country, asked once per country and then kept for every project.', guidance: plan.COUNTRY_GUIDANCE, rules: plan.COUNTRY_RULES },
  {
    id: 'service-rules',
    about: 'Pipe speeds, head, drain and stack capacities, trap-to-vent distances, voltage drop, three-phase threshold and fault level of a country, with their source. Asked once per country and kept.',
    guidance: SERVICE_RULES_GUIDANCE,
    rules: SERVICE_RULES_RULES,
  },
];

const BY_ID = new Map(PROMPTS.map((p) => [p.id, p]));

/** A prompt as it is sent: the guidance, then the rules. */
export function prompt(id: string): string {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`There is no prompt "${id}".`);
  return [entry.guidance, entry.rules].filter(Boolean).join('\n\n');
}
