import { describe, expect, it } from 'vitest';
import { HISTORY_CHARS, HISTORY_MESSAGES, trimHistory } from '../src/index.js';

const msg = (text: string, role: 'user' | 'assistant' = 'user') => ({ role, text });

describe('earlier conversation sent to the model', () => {
  it('keeps the newest messages, oldest first, up to the count', () => {
    const history = Array.from({ length: 40 }, (_, i) => msg(`m${i}`));
    const kept = trimHistory(history);
    expect(kept.length).toBe(HISTORY_MESSAGES);
    expect(kept[0]!.text).toBe(`m${40 - HISTORY_MESSAGES}`);
    expect(kept.at(-1)!.text).toBe('m39');
  });

  it('never sends more than the character budget, however long the messages', () => {
    const history = Array.from({ length: 16 }, (_, i) => msg(`${i}:`.padEnd(20000, 'x')));
    const kept = trimHistory(history);
    const total = kept.reduce((n, m) => n + m.text.length, 0);
    expect(total).toBeLessThanOrEqual(HISTORY_CHARS);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.at(-1)!.text.startsWith('15:')).toBe(true);
  });

  it('shortens a long message in the middle, keeping its start and end', () => {
    const long = 'START ' + 'x'.repeat(30000) + ' END';
    const [kept] = trimHistory([msg(long, 'assistant')]);
    expect(kept!.role).toBe('assistant');
    expect(kept!.text.startsWith('START')).toBe(true);
    expect(kept!.text.endsWith('END')).toBe(true);
    expect(kept!.text).toContain('shortened');
    expect(kept!.text.length).toBeLessThan(long.length);
  });

  it('leaves short histories as they are', () => {
    const history = [msg('hi'), msg('hello', 'assistant')];
    expect(trimHistory(history)).toEqual(history);
    expect(trimHistory([])).toEqual([]);
  });
});
