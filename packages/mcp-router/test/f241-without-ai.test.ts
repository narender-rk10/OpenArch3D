/** F-241: which messages the built-in rules may answer when the AI cannot. */
import { SpecError } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { aiUnavailable, servicesAsked } from '../src/index.js';

describe('F-241 without the AI', () => {
  it('takes plain requests for wiring and pipes', () => {
    expect(servicesAsked('Design the wiring, plumbing and AC, with an AC in each bedroom')).toEqual({ systems: ['electrical', 'plumbing'], extras: ['hvac'], acTypes: ['bedroom'] });
    expect(servicesAsked('add plumbing')).toEqual({ systems: ['plumbing'], extras: [], acTypes: [] });
    expect(servicesAsked('Show 3D view of services')?.systems).toEqual(['electrical', 'plumbing']);
    expect(servicesAsked('do electrical with ACs in the living room and bedrooms, a geyser in the bathroom')?.acTypes).toEqual(['bedroom', 'living']);
  });
  it('leaves questions, changes and everything else to the assistant', () => {
    for (const text of ['What does the wiring cost?', 'cant see pipes and wiring', 'Remove the pipes in the kitchen', 'Move the socket and add wiring', 'Add a balcony', 'Design a 2 bedroom flat', 'wiring']) expect(servicesAsked(text), text).toBeNull();
  });
  it('knows a busy AI from a wrong key', () => {
    expect(aiUnavailable(new SpecError('INTERNAL', 'The LLM gateway returned HTTP 503.', { retryable: true }))).toBe(true);
    expect(aiUnavailable(new SpecError('UPSTREAM_RATE_LIMIT', 'limit', { retryable: false }))).toBe(true);
    expect(aiUnavailable(new SpecError('INTERNAL', 'The LLM gateway returned HTTP 401.', { retryable: false }))).toBe(false);
    expect(aiUnavailable(new Error('x'))).toBe(false);
  });
});
