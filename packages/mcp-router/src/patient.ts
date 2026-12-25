import type { Llm } from './llm.js';

type Request = Parameters<Llm['complete']>[0];

const SHORTER = '\n\nYour last answer was cut off before it was finished: nearly all of it went on thinking. Decide quickly, write no plan and no alternatives, and give the whole answer at once in at most 250 lines of code. Use loops and small functions for what repeats.';

/**
 * One call to the writer, with patience: a busy provider is asked again after a wait (F-258), and an answer
 * cut off for length is asked for once more, shorter (F-261). `again` counts that second paid call.
 */
export async function patient(llm: Llm, request: Request, again?: () => void): Promise<string> {
  let asked = request;
  for (let attempt = 0; ; attempt++) {
    try {
      return await llm.complete(asked);
    } catch (error) {
      if (asked === request && /too long for the model/.test((error as Error).message)) {
        again?.();
        asked = { ...request, user: request.user + SHORTER };
        continue;
      }
      // An empty answer is a hiccup of the provider, not of what was asked.
      const passing = (error as { retryable?: boolean }).retryable || /empty response/.test((error as Error).message);
      if (attempt >= 2 || !passing) throw error;
      await new Promise((done) => setTimeout(done, 4000 * 2 ** attempt));
    }
  }
}
