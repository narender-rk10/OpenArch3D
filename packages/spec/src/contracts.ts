import { monotonicFactory } from 'ulid';
import { z } from 'zod';

/** §0.2 Error Code Registry. */
export const ERROR_CODES = {
  SPEC_INVALID: { meaning: 'Fails zod schema', retryable: false },
  SPEC_INCOMPLETE: { meaning: 'Missing required program fields', retryable: false },
  GEOMETRY_SELF_INTERSECT: { meaning: 'Walls cross or duplicate', retryable: false },
  OPENING_OUT_OF_BOUNDS: { meaning: 'Door/window distance exceeds wall', retryable: false },
  LINT_FAIL: { meaning: 'One or more validation rules failed', retryable: false },
  ASSET_NOT_FOUND: { meaning: 'Catalog id missing', retryable: true },
  RENDER_TIMEOUT: { meaning: 'Cloud render exceeded budget', retryable: true },
  RENDER_FAILED: { meaning: 'Engine returned failure', retryable: false },
  EXPORT_FAILED: { meaning: 'PDF/DXF/GLB write error', retryable: true },
  UPSTREAM_RATE_LIMIT: { meaning: 'Provider throttled', retryable: true },
  INTERNAL: { meaning: 'Uncaught', retryable: true },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

const errorCodeNames = Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]];
export const ErrorCodeSchema = z.enum(errorCodeNames);

/** A thrown error that carries a registry code. Retryability defaults from the registry. */
export class SpecError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly hint?: string;

  constructor(code: ErrorCode, message: string, opts: { hint?: string; retryable?: boolean } = {}) {
    super(message);
    this.name = 'SpecError';
    this.code = code;
    this.retryable = opts.retryable ?? ERROR_CODES[code].retryable;
    if (opts.hint !== undefined) this.hint = opts.hint;
  }
}

/** §0.3 ID conventions. */
export const UlidSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'must be a ULID');
export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be a lowercase slug such as "wall-living-north"');

/** §0.1 Job Envelope. Every async operation returns this shape. */
export const JobTypeSchema = z.enum(['render', 'video', 'export', 'publish', 'design']);
export const JobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);

export function jobSchema<T extends z.ZodType>(result: T) {
  return z.strictObject({
    jobId: UlidSchema,
    type: JobTypeSchema,
    status: JobStatusSchema,
    progress: z.number().min(0).max(1),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    result: result.optional(),
    error: z
      .strictObject({ code: ErrorCodeSchema, message: z.string(), retryable: z.boolean() })
      .optional(),
    meta: z.record(z.string(), z.string()),
  });
}

export interface Job<T> {
  jobId: string;
  type: 'render' | 'video' | 'export' | 'publish' | 'design';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress: number;
  createdAt: string;
  updatedAt: string;
  result?: T;
  error?: { code: ErrorCode; message: string; retryable: boolean };
  meta: Record<string, string>;
}

const nextUlid = monotonicFactory();
/** Not `@deterministic`: only call at an entry point such as parse_brief, never in a compiler. */
export function newId(): string {
  return nextUlid();
}

/** The issue shape shared by validators, compilers and lint rules. */
export interface Issue {
  /** A registry code, or a rule id such as `room.minArea`. */
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  hint?: string;
  /** Spec path such as `levels[0].walls[2].start`. */
  path?: string;
  /** Ids of the spec entities involved (wallId, roomId, openingId), sorted. */
  refs?: string[];
}
