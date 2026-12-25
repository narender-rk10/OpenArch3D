import { describeParts } from '@openarch3d/integrator';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { areaSchedule, compilePlan } from '@openarch3d/compiler-2d';
import { isKind, settingKeys, type Kind } from '@openarch3d/engineering';
import type { BuildingSpec } from '@openarch3d/spec';
import type { ChatLlm, ChatMessage, ChatTool } from './llm.js';
import { prompt } from './prompts/index.js';
import { recordOf, type StoredProject } from './store.js';

/**
 * The tool-choosing loop for our own app. The user writes a requirement, the model picks tools from
 * the MCP server's list, and this runs them through a real MCP client, until the model answers.
 * Models never see geometry or signed links; they get short summaries, and the UI gets the rest.
 */

export const MAX_AGENT_STEPS = 12;
const MAX_RESULT_CHARS = 20000;
/** Earlier messages the model sees, at most. The server reads no more than this from the database. */
export const HISTORY_MESSAGES = 16;
/** Characters of earlier conversation sent with each model call, so cost cannot grow without end. */
export const HISTORY_CHARS = 24000;
/** One long earlier message keeps its start and end, up to this many characters. */
const HISTORY_MESSAGE_CHARS = 6000;

/**
 * The newest earlier messages that fit the budget, oldest first. A long message is shortened in the
 * middle, so its question and its conclusion both survive.
 */
export function trimHistory<T extends { text: string }>(history: T[], maxMessages = HISTORY_MESSAGES, maxChars = HISTORY_CHARS): T[] {
  const out: T[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0 && out.length < maxMessages; i--) {
    const entry = history[i]!;
    let text = entry.text;
    if (text.length > HISTORY_MESSAGE_CHARS) {
      const half = Math.floor((HISTORY_MESSAGE_CHARS - 20) / 2);
      text = `${text.slice(0, half)}\n[… shortened …]\n${text.slice(-half)}`;
    }
    if (used + text.length > maxChars) break;
    used += text.length;
    out.unshift({ ...entry, text });
  }
  return out;
}

/** Filled in by the server, so a model cannot aim a tool at another project or pricing table. */
const HIDDEN_INPUTS = new Set(['at', 'images', 'spec', 'specId', 'issues', 'draco', 'pricingTableId', 'units', 'constraints', 'logoDataUrl', 'callToAction', 'furnish', 'targetBuyer', 'goal', 'buildingId', 'board', 'budget', 'outputs']);
/** These tools start from what the user has saved for the project's marketing. */
const USES_MARKETING_DEFAULTS = new Set(['create_marketing', 'compose_video', 'create_pictures', 'create_tour']);
/**
 * F-190: one tool only the studio's chat has, because only there is a walkthrough open beside it: it
 * plays a showing, or changes how the walkthrough is seen. Outside clients have the tour link instead.
 */
export const WALKTHROUGH_VIEW = 'walkthrough_view';
export const WALKTHROUGH_SHOWS = ['start-tour', 'stop-tour', 'walk', 'fly', 'top', 'clay', 'colour', 'style-modern', 'style-scandinavian', 'style-luxury', 'style-designed', 'share-buyers', 'services-3d', 'services-walk'] as const;
const walkthroughTool: ChatTool = {
  type: 'function',
  function: {
    name: WALKTHROUGH_VIEW,
    description:
      'Change the walkthrough open in the Tour tab, which this opens: "start-tour" plays a showing for a buyer (up to the door, through every room with its size and a selling point, then up to the whole home from above, with soft music); "stop-tour"; "walk" on foot; "fly" freely through walls and over the roof; "top" the level from above with the roof off; "clay" everything plain white like an architect\'s model; "colour" the materials back; "style-modern", "style-scandinavian", "style-luxury" the same home furnished in that style, "style-designed" back as planned (a preview, not saved); "share-buyers" opens the panel to make a link for buyers, which the user creates and sends. "services-3d" opens a different page, not the walkthrough: the Services page, with the wiring, pipes and ducts in 3D inside a see-through building. "services-walk" walks through those same pipes and cables on foot.',
    parameters: { type: 'object', properties: { show: { type: 'string', enum: [...WALKTHROUGH_SHOWS] } }, required: ['show'] },
  },
};
/**
 * F-192: one more studio-only tool. It lists the AI models the provider offers and chooses the ones that
 * answer this account from the next message on. The 3D itself is always made by the app, never by a model.
 */
export const AI_MODEL = 'ai_model';
const aiModelTool: ChatTool = {
  type: 'function',
  function: {
    name: AI_MODEL,
    description:
      'The AI models that answer this chat and make realistic pictures. "list" gives every chat and picture model the provider offers, newest first, and which are in use. "choose" sets chat (a chat model id) and/or image (a picture model id), used from the next message on; "default" as the id goes back to the server\'s default. Use the exact id from the list.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'choose'] },
        chat: { type: 'string', description: 'A chat model id, or "default".' },
        image: { type: 'string', description: 'A picture model id, or "default".' },
      },
      required: ['action'],
    },
  },
};

/** What the studio lets the chat do with the account's models. */
export interface ModelControl {
  list(): Promise<{ chat: string | null; image: string | null; models: { id: string; name: string; kind: string }[] }>;
  choose(wanted: { chat?: string | null; image?: string | null }): Promise<{ chat: string | null; image: string | null } | { error: string }>;
}

/**
 * F-233: one more studio-only tool. It keeps the words and facts adverts and the buyers' welcome screen
 * use, which were once typed in a form of their own.
 */
export const SELLING_DETAILS = 'selling_details';
const SELLING_TEXTS = ['headline', 'tagline', 'description', 'price', 'contactName', 'phone', 'email', 'website', 'registrationNo', 'callToAction', 'businessName', 'location', 'targetBuyer', 'goal'] as const;
const sellingDetailsTool: ChatTool = {
  type: 'function',
  function: {
    name: SELLING_DETAILS,
    description:
      'Save what adverts, videos and the buyers\' welcome screen say: send only the fields that change, "" to clear one. With no fields it reads what is saved. price, contactName, phone, email, website and registrationNo only as the user gave them.',
    parameters: {
      type: 'object',
      properties: {
        ...Object.fromEntries(SELLING_TEXTS.map((key) => [key, { type: 'string' }])),
        highlights: { type: 'array', items: { type: 'string' }, description: 'At most 6, short.' },
        language: { type: 'string', enum: ['en', 'hi', 'mr'] },
        accent: { type: 'string', description: 'Brand colour, #rrggbb' },
        audience: { type: 'string', enum: ['builder', 'architect', 'homeowner'], description: 'Who is advertising' },
        style: { type: 'string', enum: ['modern', 'warm', 'luxury', 'minimal'] },
      },
    },
  },
};

/** What the studio lets the chat do with the project's selling details. The logo is never given to a model. */
export interface SellingControl {
  read(): Promise<Record<string, unknown>>;
  save(change: Record<string, unknown>): Promise<{ saved: Record<string, unknown> } | { error: string }>;
}

/** F-233: the settings kept with each engineering report, so a limit said once in the chat stays. */
export interface ReportControl {
  read(kind: string): Promise<Record<string, unknown>>;
  save(kind: string, options: Record<string, unknown>): Promise<void>;
}

const digitsOf = (text: string) =>
  text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/\D/g, '');

/**
 * Facts a buyer would act on that the user never said. A price or a phone number must hold only digits
 * the user wrote; an address must be in their words. @deterministic
 */
export function unsaidDetails(change: Record<string, unknown>, said: string): string[] {
  const words = said.toLowerCase();
  const digits = digitsOf(said);
  return ['price', 'phone', 'registrationNo', 'email', 'website', 'contactName'].filter((key) => {
    const value = change[key];
    if (typeof value !== 'string' || !value.trim()) return false;
    if (words.includes(value.trim().toLowerCase())) return false;
    if (key === 'email' || key === 'website' || key === 'contactName') return true;
    if (key === 'phone') return !digitsOf(value) || !digits.includes(digitsOf(value).slice(-10));
    const groups = value.match(/[\d०-९][\d०-९,]*/g) ?? [];
    return groups.length === 0 || !groups.every((group) => digits.includes(digitsOf(group)));
  });
}

/** Settings said now, over those kept: null takes one away, and rates or limits are changed one by one. @deterministic */
export function mergeSettings(kept: Record<string, unknown>, given: Record<string, unknown>): Record<string, unknown> {
  const { reset, ...changes } = given;
  const out: Record<string, unknown> = reset === true ? {} : { ...kept };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete out[key];
    else if ((key === 'rates' || key === 'override') && typeof value === 'object' && !Array.isArray(value)) {
      const inner = mergeSettings((out[key] as Record<string, unknown> | undefined) ?? {}, value as Record<string, unknown>);
      if (Object.keys(inner).length > 0) out[key] = inner;
      else delete out[key];
    } else out[key] = value;
  }
  // A country chosen now replaces a rule set chosen before it.
  if (typeof changes['country'] === 'string') delete out['ruleSet'];
  return out;
}

/** Tools offered to outside MCP clients but not to the app's own chat, which runs a plan straight away. */
// get_services: the chat reads points from design_services and edit_services (an empty edit list reads them).
const HIDDEN_TOOLS = new Set<string>(['plan_project', 'get_services']);

/** Writing this by hand gives a schema every provider accepts, unlike the MCP tool's own union. */

const PATCH_PARAMETERS = {
  type: 'object',
  properties: {
    patch: {
      type: 'array',
      description: 'RFC 6902 operations. Read the spec with get_spec first to find array positions.',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'remove', 'replace'] },
          path: { type: 'string', description: 'JSON Pointer, such as /levels/0/openings/2/offset' },
          value: { description: 'The new value. Not used by remove.' },
        },
        required: ['op', 'path'],
      },
    },
  },
  required: ['patch'],
};

/** How long one tool may take before the agent gives up on it. */
const TOOL_TIMEOUT_MS = 45 * 60 * 1000;

/** Tools that can start a project before there is any plan. */
const STARTS_PROJECT = new Set(['edit_district', 'make_object', 'write_scene', 'run_plan']);

/** A brief, or the same patch with no notes: the tool's own description says where the district is. */
const DISTRICT_PATCH = {
  type: 'object',
  properties: {
    brief: { type: 'string' },
    patch: {
      type: 'array',
      items: { type: 'object', properties: { op: { type: 'string', enum: ['add', 'remove', 'replace'] }, path: { type: 'string' }, value: {} }, required: ['op', 'path'] },
    },
  },
};

/** Keep to the small JSON Schema subset that every provider's function calling accepts. */
function simplify(schema: any): any {
  if (Array.isArray(schema)) return schema.map(simplify);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'additionalProperties' || key === 'default' || key === 'pattern') continue;
    if (key === 'const') out.enum = [value];
    else if (key === 'oneOf') out.anyOf = simplify(value);
    else if (key === 'properties') {
      out.properties = Object.fromEntries(
        Object.entries(value as object)
          .filter(([name]) => !HIDDEN_INPUTS.has(name))
          .map(([name, inner]) => [name, simplify(inner)]),
      );
    } else if (key === 'required') {
      const required = (value as string[]).filter((name) => !HIDDEN_INPUTS.has(name));
      if (required.length > 0) out.required = required;
    } else out[key] = simplify(value);
  }
  return out;
}

/** Offer the MCP server's tools to a model. @deterministic */
export function toChatTools(tools: { name: string; description?: string | undefined; inputSchema: unknown }[]): ChatTool[] {
  return tools
    .filter((tool) => !HIDDEN_TOOLS.has(tool.name))
    .map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description ?? tool.name,
        parameters: tool.name === 'update_spec' ? PATCH_PARAMETERS : tool.name === 'edit_district' ? DISTRICT_PATCH : simplify(tool.inputSchema),
      },
    }));
}

/** Remove links, because a model does not need them, and must not repeat a made-up one. */
function withoutLinks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLinks);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/url$/i.test(key))
      .map(([key, inner]) => [key, withoutLinks(inner)]),
  );
}

/** The short version of a result that goes to the model. Full results go to the UI. @deterministic */
export function summarizeForModel(name: string, value: any): string {
  let summary: unknown;
  if (value.error) {
    summary = { error: { code: value.error.code, message: value.error.message, hint: value.error.hint } };
  } else if (name === 'parse_brief') {
    summary = {
      rooms: value.spec.program.rooms.map((room: any) => ({ id: room.roomId, type: room.type, targetArea: room.targetArea, level: room.levelId })),
      assumptions: value.assumptions,
      unresolved: value.unresolved,
    };
  } else if (name === 'compile_plan') {
    summary = {
      rooms: value.schedule.flatMap((schedule: any) => schedule.rows.map((row: any) => ({ id: row.roomId, label: row.label, areaM2: Math.round(row.area * 10) / 10 }))),
      netAreaM2: value.schedule.reduce((sum: number, schedule: any) => sum + schedule.total, 0),
      lint: { passed: value.lint.passed, issues: value.lint.issues.map((issue: any) => ({ code: issue.code, severity: issue.severity, message: issue.message, hint: issue.hint })) },
      shownToUser: 'The floor plan is now on screen in the Plan tab.',
    };
  } else if (name === 'fix_plan') {
    summary = { changes: value.diff.length, lint: { passed: value.lint.passed, issues: value.lint.issues.map((issue: any) => issue.message) }, ...(value.error ? { error: value.error } : {}) };
  } else if (name === 'export_pdf') {
    summary = { status: value.job.status, shownToUser: 'The file is under Export, the button at the top right.' };
  } else if (name === 'create_tour') {
    summary = { shownToUser: 'The walkthrough is now in the Tour tab.' };
  } else if (name === 'create_pictures') {
    summary = { status: value.job.status, ...(value.job.error ? { error: value.job.error.message } : {}), shownToUser: 'The pictures are being made, and will appear in the Marketing tab next to the 3D view each came from. Tell the user to check them, because AI can add things that are not in the plan, and that they can remove any or upload their own instead.' };
  } else if (name === 'compose_video' || name === 'create_marketing') {
    summary = { status: value.job.status, ...(value.job.error ? { error: value.job.error.message } : {}), shownToUser: 'It is being made now, and will appear in the Marketing tab by itself. Do not check on it. Tell the user it is on its way, not that it is finished.' };
  } else if (name === 'run_plan' || name === 'redo_part') {
    summary = { status: value.job.status, shownToUser: 'It is being built now, part by part, on the Design step, which shows every part as it arrives. Do not check on it. Tell the user it has started and roughly what it will make.' };
  } else if (name === 'design_utilities' || name === 'edit_utilities') {
    summary = {
      summary: value.summary,
      warnings: (value.warnings ?? []).filter((w: any) => w.level !== 'info').slice(0, 8).map((w: any) => w.text),
      notes: value.notes,
      plants: value.facilities?.map((f: any) => `${f.id}: ${f.name}`),
      shownToUser: 'The maps, checks, reach to schools and parks, quantities and costs are on the Utilities step, where plants can be dragged. The walkthrough shows the mains under the roads with their flows.',
    };
  } else if (name === 'engineering_report') {
    summary = {
      title: value.title,
      summary: value.summary,
      findings: (value.findings ?? []).filter((f: any) => f.status !== 'pass').slice(0, 12).map((f: any) => `${f.status}: ${f.message}`),
      assumptions: value.assumptions?.slice(0, 6),
      ...(value.settings ? { settingsKept: value.settings, settingNames: value.settingNames } : {}),
      ...(value.kind === 'cost' && Array.isArray(value.data?.rates) ? { rateNames: value.data.rates.map((r: any) => `${r.key}: ${r.item}, ${Math.round(r.rate * 100) / 100} per ${r.unit}`) } : {}),
      ...(value.kind === 'codes' && value.data?.ruleSet ? { limitNames: Object.fromEntries(Object.entries(value.data.ruleSet).filter(([, limit]) => typeof limit === 'number')) } : {}),
      shownToUser: 'The tables, the plan with the marks on it and the settings used are on the Services tab, under this report. The user changes a setting by telling you. It is preliminary: a licensed engineer must check it.',
    };
  } else if (name === 'design_services' || name === 'edit_services' || name === 'get_services') {
    summary = {
      summary: value.summary,
      warnings: (value.warnings ?? []).slice(0, 8).map((w: any) => w.text),
      notes: value.notes,
      circuits: value.electrical?.circuits?.map((c: any) => `${c.id}: ${c.name}`),
      points: value.points?.slice(0, 120),
      fixtures: value.plumbing?.fixtures?.map((f: any) => `${f.id}: ${f.label}`),
      shownToUser: 'The drawings, the circuits, the checks and the quantities are on the Services step, where they can be edited by hand. The 3D view and the walkthrough show the cables and pipes with their flows.',
    };
  } else if (name === 'export_ifc') {
    summary = { counts: value.counts, shownToUser: 'The IFC file is ready to download under Export, the button at the top right.' };
  } else if (name === 'export_cad') {
    summary = { counts: value.counts, warnings: value.warnings?.slice(0, 5), shownToUser: 'The DWG and the DXF are ready to download under Export, the button at the top right, as CAD drawings.' };
  } else if (name === 'build_3d') {
    summary = { stats: value.stats, shownToUser: 'The 3D model is now in the 3D tab.' };
  } else {
    summary = withoutLinks(value);
  }
  return JSON.stringify(summary).slice(0, MAX_RESULT_CHARS);
}

export type AgentEvent =
  | { type: 'tool_start'; name: string }
  | { type: 'tool_end'; name: string; ok: boolean; result: Record<string, unknown> }
  | { type: 'reply'; text: string };

export interface AgentContext {
  /** Region defaults, in words the model can use. */
  regionNote: string;
  specId: string | null;
  /** F-259: the project has a map, which a new plan would throw away. */
  hasMap?: boolean;
  /** Current plan in brief, so a follow-up request has context. */
  planNote?: string;
  /** Added to tool input by the server, never by the model. */
  pricingTableId: string;
  parseBriefDefaults: { units?: 'metric' | 'imperial'; constraints?: Record<string, unknown> };
  /** F-232: what the project was created as (its parts), in words. */
  partsNote?: string;
  /** F-232: what a build makes, from the project's parts, such as its wiring. */
  buildOutputs?: string[];
  /** F-232: the model calls a build may use now, set aside by the caller; 0 when today's are used up. */
  buildBudget?: () => number;
  /** What the user saved in the Marketing tab, including a logo the model never sees. */
  marketingDefaults?: Record<string, unknown>;
}

/**
 * The current plan's real size and furniture, so a follow-up question is answered from facts.
 * @deterministic
 */
export function describePlan(spec: BuildingSpec, furniture: Record<string, { placed: { itemId: string }[] }> = {}): string {
  const rooms = spec.program.rooms.map((room) => `${room.label} (${room.roomId})`).join(', ');
  const parts = [`Its rooms are: ${rooms}.`];
  if (spec.levels.some((level) => level.walls.length > 0)) {
    const total = compilePlan(spec).map(areaSchedule).reduce((sum, level) => sum + level.total, 0);
    parts.push(`Room area in all is ${Math.round(total)} m², on ${spec.levels.length} ${spec.levels.length === 1 ? 'floor' : 'floors'}.`);
  } else {
    parts.push('It has not been drawn yet, so its real area is not known.');
  }
  const counts = new Map<string, number>();
  for (const { placed } of Object.values(furniture)) for (const { itemId } of placed) counts.set(itemId, (counts.get(itemId) ?? 0) + 1);
  const items = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([id, count]) => `${count} × ${id}`);
  parts.push(items.length > 0 ? `Furniture saved so far: ${items.join(', ')}.` : 'No furniture has been saved yet.');
  parts.push(`Brief: ${spec.metadata.brief.slice(0, 500)}`);
  return parts.join(' ');
}

/**
 * What the agent is told about a saved project: its first building, and how its parts sit, outer to
 * inner. A project can be an outer area alone, with no building yet.
 */
export function describeProject(stored: StoredProject): string | undefined {
  const parts: string[] = [];
  if (stored.spec.buildings.length > 0) {
    const record = recordOf(stored);
    parts.push(describePlan(record.spec, record.furniture));
  }
  // F-173: how the parts sit, outer to inner, when there is more than one building's worth to say.
  if (stored.spec.district || stored.spec.buildings.length > 1) {
    parts.push(describeParts(stored.spec));
  }
  // F-232: so "redo the living room" names the right part.
  const designed = stored.spec.design?.parts ?? [];
  if ((stored.spec.district?.context?.buildings.length || stored.spec.district?.parcels.some((p) => p.massing && !p.buildingId)) && !designed.some((p) => p.kind === 'street')) parts.push('Its other buildings are plain blocks so far; redo_part with partId streets draws them.');
  if (designed.length > 0) parts.push(`Designed parts, for redo_part: ${designed.map((p) => `${p.partId} (${p.title})`).join(', ')}.`);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function systemPrompt(context: AgentContext): string {
  return `${prompt('chat')}

Project: ${context.regionNote}${context.partsNote ? ` ${context.partsNote}` : ''}
${context.specId ? `This project has a plan. ${context.planNote ?? ''}` : 'This project has no plan yet.'}`;
}

interface KnownFacts {
  /** Tools whose latest call failed. A later success of the same tool clears it. */
  failed: Map<string, { message?: string; hint?: string }>;
  plan?: { rooms: number; areaM2: number; levels: number; passed: boolean };
  assumptions?: string[];
}

function noteResult(facts: KnownFacts, name: string, ok: boolean, result: any): void {
  if (!ok) {
    facts.failed.set(name, result.error ?? {});
    return;
  }
  facts.failed.delete(name);
  if (name === 'parse_brief') facts.assumptions = result.assumptions;
  if (name === 'compile_plan') {
    const schedule: { rows: unknown[]; total: number }[] = result.schedule;
    facts.plan = {
      rooms: schedule.reduce((sum, level) => sum + level.rows.length, 0),
      areaM2: schedule.reduce((sum, level) => sum + level.total, 0),
      levels: schedule.length,
      passed: result.lint.passed,
    };
  }
}

/**
 * What to say when a model gives no words, as some do after a tool result. It repeats only tool
 * results, so it can never claim success for work that failed, or hide that the plan grew a floor.
 * @deterministic
 */
export function factualReply(used: { name: string; ok: boolean }[], facts: KnownFacts): string {
  const problem = [...facts.failed.values()].at(-1);
  const parts: string[] = [];
  if (facts.failed.size > 0) parts.push(`I could not finish this. ${problem?.message ?? 'A step failed.'}${problem?.hint ? ` ${problem.hint}` : ''}`);
  if (facts.plan) {
    const { rooms, areaM2, levels, passed } = facts.plan;
    const size = `${rooms} rooms, ${Math.round(areaM2)} m² in all, on ${levels} ${levels === 1 ? 'floor' : 'floors'}`;
    parts.push(passed ? `The plan is in the Plan tab: ${size}.` : `The plan in the Plan tab still has problems to fix: ${size}.`);
    parts.push('Please check that this is what you asked for.');
  }
  if (facts.assumptions?.length) parts.push(`Assumptions: ${facts.assumptions.map((item) => item.replace(/\.+$/, '')).join('; ')}.`);
  if (parts.length > 0) return parts.join(' ');
  return used.length === 0 ? 'The model did not answer. Please try again.' : 'Done. See the tabs for the results.';
}

/**
 * Run one user turn to completion. Failures of a single tool go back to the model, which can
 * recover. A failure to reach the model itself is thrown for the caller to show.
 */
export async function runAgent(opts: {
  llm: ChatLlm;
  mcp: Client;
  context: AgentContext;
  history: { role: 'user' | 'assistant'; text: string }[];
  message: string;
  /** Pictures the user attached to this message, as data URLs: sketches, plans or photos. */
  images?: readonly string[];
  onEvent: (event: AgentEvent) => void | Promise<void>;
  onSpec: (specId: string) => void | Promise<void>;
  /** F-192: lets the chat list and choose models. Without it the chat has no such tool. */
  models?: ModelControl;
  /** F-233: lets the chat read and save the selling details. Without it the chat has no such tool. */
  selling?: SellingControl;
  /** F-233: keeps the settings of each engineering report. Without it a setting lasts for one report. */
  reports?: ReportControl;
}): Promise<{ text: string; tools: { name: string; ok: boolean }[] }> {
  const { llm, mcp, context } = opts;
  const attachedImages = opts.images ?? [];
  const { tools: listed } = await mcp.listTools();
  const tools = [...toChatTools(listed), walkthroughTool, ...(opts.models ? [aiModelTool] : []), ...(opts.selling ? [sellingDetailsTool] : [])];
  let marketing = context.marketingDefaults;
  const known = new Map(listed.map((tool) => [tool.name, tool]));
  let specId = context.specId;
  let hasMap = context.hasMap ?? false;
  const used: { name: string; ok: boolean }[] = [];
  const facts: KnownFacts = { failed: new Map() };
  let askedAgain = false;

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(context) },
    ...trimHistory(opts.history).map((entry) => ({ role: entry.role, content: entry.text })),
    attachedImages.length === 0
      ? { role: 'user', content: opts.message }
      : { role: 'user', content: [{ type: 'text', text: `${opts.message}\n\n[${attachedImages.length} image${attachedImages.length > 1 ? 's' : ''} attached. Tools that read images are given them.]` }, ...attachedImages.map((url) => ({ type: 'image_url' as const, image_url: { url } }))] },
  ];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    const reply = await llm.chat({ messages, tools });
    if (reply.toolCalls.length === 0) {
      // Some models stop with nothing to say, even with work left. Ask once, then report only what is known.
      if (reply.content.trim() === '' && !askedAgain) {
        askedAgain = true;
        messages.push({ role: 'user', content: 'You sent an empty reply. If the request is not finished, carry on with the tools. Otherwise tell me briefly what happened, including anything that failed.' });
        continue;
      }
      const text = reply.content.trim() || factualReply(used, facts);
      await opts.onEvent({ type: 'reply', text });
      return { text, tools: used };
    }
    messages.push({
      role: 'assistant',
      content: reply.content || null,
      tool_calls: reply.toolCalls.map((call) => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments }, ...(call.extra !== undefined ? { extra_content: call.extra } : {}) })),
    });

    for (const call of reply.toolCalls) {
      await opts.onEvent({ type: 'tool_start', name: call.name });
      const answer = (ok: boolean, result: Record<string, unknown>) => {
        used.push({ name: call.name, ok });
        noteResult(facts, call.name, ok, result);
        messages.push({ role: 'tool', tool_call_id: call.id, content: summarizeForModel(call.name, result) });
        return opts.onEvent({ type: 'tool_end', name: call.name, ok, result });
      };

      let args: Record<string, unknown>;
      try {
        args = call.arguments.trim() === '' ? {} : (JSON.parse(call.arguments) as Record<string, unknown>);
      } catch {
        await answer(false, { error: { code: 'SPEC_INVALID', message: 'Tool arguments were not valid JSON.', hint: 'Send a JSON object.' } });
        continue;
      }
      if (call.name === WALKTHROUGH_VIEW) {
        const show = args.show;
        if (typeof show !== 'string' || !(WALKTHROUGH_SHOWS as readonly string[]).includes(show)) {
          await answer(false, { error: { code: 'SPEC_INVALID', message: 'Say what to show.', hint: `Set show to one of: ${WALKTHROUGH_SHOWS.join(', ')}.` } });
        } else if (!specId) {
          await answer(false, { error: { code: 'SPEC_INVALID', message: 'There is no walkthrough yet: this project has no plan.', hint: 'Make the plan first.' } });
        } else if (show === 'services-3d') {
          await answer(true, { show, shownToUser: 'The Services page is open: every system designed so far in 3D, with a switch for each system, floor and plan view, where the user can also click and move pipes, cables and devices. If none is designed yet the page says so.' });
        } else if (show === 'services-walk') {
          await answer(true, { show, shownToUser: 'The Services walk is open: on foot through the see-through building with its pipes, cables and devices. If none is designed yet the page says so.' });
        } else await answer(true, { show, shownToUser: 'The Tour tab is open and doing it now. It needs the 3D model, which it makes if there is none.' });
        continue;
      }
      if (call.name === AI_MODEL && opts.models) {
        try {
          if (args.action === 'choose') {
            const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? (value.trim() === 'default' ? null : value.trim()) : undefined);
            const wanted = { chat: pick(args.chat), image: pick(args.image) };
            if (wanted.chat === undefined && wanted.image === undefined) {
              await answer(false, { error: { code: 'SPEC_INVALID', message: 'Say which model to use.', hint: 'Set chat or image to an id from the list.' } });
            } else {
              const done = await opts.models.choose(wanted);
              if ('error' in done) await answer(false, { error: { code: 'SPEC_INVALID', message: done.error, hint: 'Call ai_model with list to see the ids.' } });
              else await answer(true, { ...done, note: 'From the next message on.' });
            }
          } else await answer(true, await opts.models.list());
        } catch (error) {
          await answer(false, { error: { code: 'INTERNAL', message: (error as Error).message } });
        }
        continue;
      }
      if (call.name === SELLING_DETAILS && opts.selling) {
        try {
          delete args.logoDataUrl;
          const said = [...opts.history.filter((m) => m.role === 'user').map((m) => m.text), opts.message].join('\n');
          // A visiting card or a flyer in a picture can hold the facts, and only the model reads it.
          const unsaid = attachedImages.length > 0 ? [] : unsaidDetails(args, said);
          if (Object.keys(args).length === 0) await answer(true, { saved: await opts.selling.read() });
          else if (unsaid.length > 0) {
            await answer(false, { error: { code: 'SPEC_INVALID', message: `The user did not give: ${unsaid.join(', ')}.`, hint: 'Leave those out, or ask the user for them.' } });
          } else {
            const done = await opts.selling.save(args);
            if ('error' in done) await answer(false, { error: { code: 'SPEC_INVALID', message: done.error } });
            else {
              // What is made next in this same turn uses the new details; the logo stays as it was.
              marketing = { ...(marketing?.logoDataUrl ? { logoDataUrl: marketing.logoDataUrl } : {}), ...done.saved };
              await answer(true, { ...done, shownToUser: 'The details are on the Marketing tab, and new files use them.' });
            }
          }
        } catch (error) {
          await answer(false, { error: { code: 'INTERNAL', message: (error as Error).message } });
        }
        continue;
      }
      const tool = known.get(call.name);
      if (!tool || HIDDEN_TOOLS.has(call.name)) {
        await answer(false, { error: { code: 'SPEC_INVALID', message: `Unknown tool "${call.name}".`, hint: `Use one of: ${tools.map((t) => t.function.name).join(', ')}.` } });
        continue;
      }

      // Scope comes from the server. Whatever the model sent for these is replaced.
      const inputs = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      for (const name of HIDDEN_INPUTS) delete args[name];
      if ('pricingTableId' in inputs) args.pricingTableId = context.pricingTableId;
      // The model sees the pictures; the tools get the files, so it never has to copy them.
      if ('images' in inputs && attachedImages.length > 0) args.images = [...attachedImages];
      if (USES_MARKETING_DEFAULTS.has(call.name)) args = { ...marketing, ...args };
      if (call.name === 'parse_brief') Object.assign(args, context.parseBriefDefaults);
      else if ('specId' in inputs) {
        // A district can be drawn before there is any plan: it starts the project.
        // F-232: starting again builds from the brief alone; the new plan replaces the old when it is made.
        const fresh = call.name === 'run_plan' && args.fresh === true;
        if (specId) {
          if (!fresh) args.specId = specId;
        }
        else if (!STARTS_PROJECT.has(call.name)) {
          await answer(false, { error: { code: 'SPEC_INVALID', message: 'This project has no plan yet.', hint: 'Call parse_brief first.' } });
          continue;
        }
      }

      if (call.name === 'parse_brief' && specId && hasMap) {
        await answer(false, { error: { code: 'SPEC_INVALID', message: 'This project has a map, and a new plan would replace it.', hint: 'Call add_building with the same brief: it goes on the map and everything else stays.' } });
        continue;
      }
      if (call.name === 'run_plan') {
        delete args.fresh;
        if (context.buildOutputs?.length) args.outputs = context.buildOutputs;
        if (context.buildBudget) {
          const calls = context.buildBudget();
          if (calls < 1) {
            await answer(false, { error: { code: 'SPEC_INVALID', message: "Today's model calls for building are used up.", hint: 'Try again tomorrow, or redo single parts, which need only a few calls.' } });
            continue;
          }
          args.budget = calls;
        }
      }

      // F-233: a report starts from the settings kept with the project, and a new one is kept if the report takes it.
      let keep: { kind: Kind; options: Record<string, unknown>; changed: boolean } | null = null;
      if (call.name === 'engineering_report' && opts.reports && typeof args.kind === 'string' && isKind(args.kind)) {
        const given = (args.options && typeof args.options === 'object' ? args.options : {}) as Record<string, unknown>;
        const names = settingKeys(args.kind);
        const strange = Object.keys(given).filter((key) => key !== 'reset' && !names.includes(key));
        if (strange.length > 0) {
          await answer(false, { error: { code: 'SPEC_INVALID', message: `The ${args.kind} report has no setting ${strange.join(', ')}.`, hint: `Its settings: ${names.join(', ')}. reset:true goes back to the defaults.` } });
          continue;
        }
        keep = { kind: args.kind, options: mergeSettings(await opts.reports.read(args.kind), given), changed: Object.keys(given).length > 0 };
        args.options = keep.options;
      }

      // A model designing an object or a district can take minutes; the client's own limit is one.
      const result = await mcp.callTool({ name: call.name, arguments: args }, undefined, { timeout: TOOL_TIMEOUT_MS });
      const value = JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, any>;
      const ok = !result.isError;
      if (ok && keep) {
        // The report drops a rate or limit it does not know, so say so rather than keep it as if it worked.
        const inner = (keep.options.rates ?? keep.options.override ?? {}) as Record<string, unknown>;
        const taken = keep.kind === 'cost' ? (value.data?.rates ?? []).map((r: { key: string }) => r.key) : Object.keys(value.data?.ruleSet ?? {});
        const strange = Object.keys(inner).filter((key) => !taken.includes(key));
        if (strange.length > 0) {
          await answer(false, { error: { code: 'SPEC_INVALID', message: `There is no ${keep.kind === 'cost' ? 'rate' : 'limit'} called ${strange.join(', ')}. Nothing was changed.`, hint: `Use one of: ${taken.join(', ')}.` } });
          continue;
        }
        if (keep.changed) await opts.reports!.save(keep.kind, keep.options);
        value.settings = keep.options;
        value.settingNames = settingKeys(keep.kind);
      }
      if (ok && call.name === 'edit_district') hasMap = true;
      // run_plan returns only its job: the project gets its plan when the build has made one.
      if (ok && typeof value.specId === 'string' && (call.name === 'parse_brief' || (STARTS_PROJECT.has(call.name) && !specId))) {
        specId = value.specId;
        await opts.onSpec(specId);
      }
      await answer(ok, value);
    }
  }
  // Out of steps. With no tools on offer, the model can only say where things stand.
  messages.push({ role: 'user', content: 'That is all the steps allowed for this request. Tell me briefly where things stand, including anything unfinished.' });
  const last = await llm.chat({ messages, tools: [] });
  const text = last.content.trim() || `I stopped because this took more steps than allowed. The work so far is saved. ${factualReply(used, facts)}`;
  await opts.onEvent({ type: 'reply', text });
  return { text, tools: used };
}

