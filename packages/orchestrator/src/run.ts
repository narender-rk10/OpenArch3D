/**
 * F-194, the runner: fans a plan's tasks out, a few at a time, each as soon as what it needs is done.
 * It tries a task again after a failure that may pass (a dropped connection, a rate limit), keeps within
 * a budget of model calls, can be stopped, and reuses any part whose key has not changed, so a run that
 * stopped half way picks up where it was and a small change remakes only what it touches.
 */
import { ordered, type Task, type TaskKind } from './plan.js';

export type TaskState = 'waiting' | 'running' | 'done' | 'kept' | 'fallback' | 'failed' | 'skipped';

export interface TaskStatus {
  taskId: string;
  kind: TaskKind;
  title: string;
  state: TaskState;
  calls: number;
  score?: number;
  pictureUrl?: string;
  note?: string;
}

export interface TaskResult<T = unknown> {
  value: T;
  /** Model calls the task made. */
  calls: number;
  score?: number;
  pictureUrl?: string;
  note?: string;
  /** True when a plain stand-in was kept because the part could not be made well enough. */
  fallback?: boolean;
}

/** Model calls a run may make. Every call takes one first; none is made once it is spent. */
export class Budget {
  private spent = 0;
  constructor(readonly limit: number) {}
  get used(): number {
    return this.spent;
  }
  get left(): number {
    return Math.max(0, this.limit - this.spent);
  }
  /** Take one call, or say there are none left. */
  take(): boolean {
    if (this.spent >= this.limit) return false;
    this.spent++;
    return true;
  }
}

/** Thrown by a task that needs a model call when the budget is spent. */
export class OutOfBudget extends Error {
  constructor() {
    super('The model-call budget for this run is spent.');
  }
}

export interface RunContext {
  results: ReadonlyMap<string, TaskResult>;
  budget: Budget;
  /** Take a model call or throw OutOfBudget. */
  call(): void;
  /** F-287: whether a part already made may be improved once more, a version and a look at it, and still leave every part not begun its first. */
  spare(): boolean;
  signal?: AbortSignal | undefined;
}

export interface RunOptions {
  /** Tasks running at once. Default 4. */
  concurrency?: number;
  budget?: Budget;
  signal?: AbortSignal;
  /** Tries after the first, for a failure marked retryable. Default 2. */
  retries?: number;
  backoffMs?: number;
  /** A part kept from before, when its key still matches: used instead of making it again. */
  reuse?: (task: Task) => TaskResult | undefined;
  /** Every change of any task's state. */
  onUpdate?: (statuses: TaskStatus[]) => void;
}

/** Tasks whose failure does not stop the ones after them: they only add to what those get. */
const SOFT: readonly TaskKind[] = ['bible'];
const retryable = (error: unknown) => Boolean((error as { retryable?: boolean } | null)?.retryable) && !(error instanceof OutOfBudget);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function runTasks(tasks: readonly Task[], execute: (task: Task, ctx: RunContext) => Promise<TaskResult>, opts: RunOptions = {}): Promise<{ statuses: TaskStatus[]; results: Map<string, TaskResult> }> {
  const list = ordered(tasks);
  const budget = opts.budget ?? new Budget(Infinity);
  const results = new Map<string, TaskResult>();
  const status = new Map<string, TaskStatus>(list.map((t) => [t.taskId, { taskId: t.taskId, kind: t.kind, title: t.title, state: 'waiting' as TaskState, calls: 0 }]));
  const kindOf = new Map(list.map((t) => [t.taskId, t.kind]));
  const update = (taskId: string, change: Partial<TaskStatus>) => {
    Object.assign(status.get(taskId)!, change);
    opts.onUpdate?.([...status.values()].map((s) => ({ ...s })));
  };
  const finished = (id: string) => !['waiting', 'running'].includes(status.get(id)!.state);
  const blocked = (task: Task) => task.deps.find((dep) => !SOFT.includes(kindOf.get(dep)!) && ['failed', 'skipped'].includes(status.get(dep)!.state));

  const runOne = async (task: Task) => {
    const kept = opts.reuse?.(task);
    if (kept) {
      results.set(task.taskId, kept);
      update(task.taskId, { state: 'kept', calls: 0, ...(kept.score !== undefined ? { score: kept.score } : {}), ...(kept.pictureUrl ? { pictureUrl: kept.pictureUrl } : {}), note: 'Unchanged since it was last made.' });
      return;
    }
    if (budget.left <= 0) {
      update(task.taskId, { state: 'skipped', note: `No model calls left in this run (${budget.used} of ${budget.limit} used).` });
      return;
    }
    update(task.taskId, { state: 'running' });
    let calls = 0;
    const ctx: RunContext = {
      results,
      budget,
      signal: opts.signal,
      call() {
        if (!budget.take()) throw new OutOfBudget();
        calls++;
        update(task.taskId, { calls });
      },
      spare() {
        const ahead = list.filter((t) => status.get(t.taskId)!.state === 'waiting').reduce((sum, t) => sum + Math.min(2, t.budget), 0);
        return budget.left - ahead >= 2;
      },
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await execute(task, ctx);
        results.set(task.taskId, { ...result, calls });
        update(task.taskId, {
          state: result.fallback ? 'fallback' : 'done',
          calls,
          ...(result.score !== undefined ? { score: result.score } : {}),
          ...(result.pictureUrl ? { pictureUrl: result.pictureUrl } : {}),
          ...(result.note ? { note: result.note } : {}),
        });
        return;
      } catch (error) {
        if (attempt < (opts.retries ?? 2) && retryable(error) && !opts.signal?.aborted) {
          await sleep((opts.backoffMs ?? 1000) * 2 ** attempt);
          continue;
        }
        update(task.taskId, { state: error instanceof OutOfBudget ? 'skipped' : 'failed', calls, note: (error as Error).message.slice(0, 300) });
        return;
      }
    }
  };

  const running = new Set<Promise<void>>();
  const limit = Math.max(1, opts.concurrency ?? 4);
  while (list.some((t) => !finished(t.taskId))) {
    for (const task of list) {
      if (running.size >= limit) break;
      if (status.get(task.taskId)!.state !== 'waiting') continue;
      if (opts.signal?.aborted) {
        update(task.taskId, { state: 'skipped', note: 'The run was stopped.' });
        continue;
      }
      const stop = blocked(task);
      if (stop) {
        update(task.taskId, { state: 'skipped', note: `Skipped: "${status.get(stop)!.title}" did not finish.` });
        continue;
      }
      if (!task.deps.every(finished)) continue;
      const job: Promise<void> = runOne(task).finally(() => running.delete(job));
      running.add(job);
    }
    if (running.size === 0) {
      // Nothing can start and nothing runs: whatever waits can never start.
      for (const task of list) if (status.get(task.taskId)!.state === 'waiting') update(task.taskId, { state: 'skipped', note: 'What it needs did not finish.' });
      break;
    }
    await Promise.race(running);
  }
  return { statuses: [...status.values()], results };
}
