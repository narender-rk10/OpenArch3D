/** Makes a 3D model from a sentence, through an outside service. The service is swappable behind this. */

export type ModelTask = { status: 'running'; progress: number } | { status: 'done'; glbUrl: string } | { status: 'failed'; message: string };

export interface ModelGenerator {
  start(prompt: string): Promise<string>;
  check(taskId: string): Promise<ModelTask>;
  download(glbUrl: string): Promise<Uint8Array>;
}

export const MAX_MODEL_PROMPT_CHARS = 1000;
const MAX_MODEL_BYTES = 40 * 1024 * 1024;
const TRIPO_API = 'https://openapi.tripo3d.ai/v3';
const TRIPO_MODEL = 'v3.1-20260211';

interface TripoAnswer {
  code?: number;
  message?: string;
  data?: { task_id?: string; status?: string; progress?: number; output?: { model_url?: string } };
}

/** Tripo's text-to-model API. It charges only for a model that succeeds. */
export function createTripoGenerator(opts: { apiKey: string; fetch?: typeof globalThis.fetch }): ModelGenerator {
  const request = opts.fetch ?? globalThis.fetch;
  const headers = { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' };
  const read = async (response: Response): Promise<TripoAnswer> => {
    const body = (await response.json().catch(() => ({}))) as TripoAnswer;
    // The service's words stay in the log. People see what to do about it.
    if (response.status === 401 || response.status === 403) throw new Error('The AI model service refused the API key.');
    if (response.status === 402) throw new Error('The AI model service account is out of credits.');
    if (!response.ok || (body.code !== undefined && body.code !== 0)) throw new Error('The AI model service could not take that request.');
    return body;
  };
  return {
    async start(prompt) {
      const answer = await read(await request(`${TRIPO_API}/generation/text-to-model`, { method: 'POST', headers, body: JSON.stringify({ prompt, model: TRIPO_MODEL, texture: true, pbr: true }) }));
      const taskId = answer.data?.task_id;
      if (!taskId) throw new Error('The AI model service did not start the model.');
      return taskId;
    },
    async check(taskId) {
      const { data } = await read(await request(`${TRIPO_API}/tasks/${encodeURIComponent(taskId)}`, { headers }));
      const status = data?.status;
      if (status === 'success') {
        const glbUrl = data?.output?.model_url;
        return glbUrl ? { status: 'done', glbUrl } : { status: 'failed', message: 'The service finished without a model.' };
      }
      if (status === 'failed' || status === 'cancelled' || status === 'banned' || status === 'expired') return { status: 'failed', message: 'The service could not make that model. Try wording it differently.' };
      // Queued, running, or a state it may add later: neither success nor failure.
      return { status: 'running', progress: data?.progress ?? 0 };
    },
    async download(glbUrl) {
      if (!glbUrl.startsWith('https://')) throw new Error('The service gave an unsafe address for the model.');
      const response = await request(glbUrl);
      if (!response.ok) throw new Error('The finished model could not be downloaded.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_MODEL_BYTES) throw new Error('The finished model is over 40 MB.');
      return bytes;
    },
  };
}

/** Each model costs money, so an organization has a daily limit. Counts reset on restart. */
export class DailyLimit {
  /** Counts for one day only: when the day changes, yesterday's counts are dropped. */
  private used = new Map<string, number>();
  private day = '';
  /** The day of each organization's last take, so a give-back after midnight returns it to that day. */
  private readonly lastTake = new Map<string, string>();

  constructor(
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private today(): string {
    const day = this.now().toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.used = new Map();
      this.lastTake.clear();
    }
    return day;
  }

  take(orgId: string): boolean {
    this.today();
    const count = this.used.get(orgId) ?? 0;
    if (count >= this.limit) return false;
    this.used.set(orgId, count + 1);
    this.lastTake.set(orgId, this.day);
    return true;
  }

  /** Undo a take whose work could not start. A take from a day that has passed is already forgotten. */
  giveBack(orgId: string): void {
    const takenOn = this.lastTake.get(orgId);
    this.today();
    if (takenOn !== this.day) return;
    const left = (this.used.get(orgId) ?? 0) - 1;
    if (left > 0) this.used.set(orgId, left);
    else this.used.delete(orgId);
  }

  /** Organizations with a count today. */
  get size(): number {
    this.today();
    return this.used.size;
  }
}
