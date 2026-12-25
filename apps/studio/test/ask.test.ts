import { describe, expect, it } from 'vitest';
import { withAsk } from '../web/src/ask.js';

describe('words a screen puts in the assistant (F-232)', () => {
  it('keeps what was typed, and swaps one style for another', () => {
    const styles = ['Style: Japandi', 'Style: Art deco'];
    const first = withAsk('A flat of 90 m²', { words: styles[0]!, instead: styles });
    expect(first).toBe('A flat of 90 m²\nStyle: Japandi');
    expect(withAsk(first, { words: styles[1]!, instead: styles })).toBe('A flat of 90 m²\nStyle: Art deco');
  });

  it('adds nothing for a button that only opens the assistant, and never says a thing twice', () => {
    expect(withAsk('Hello', { words: '' })).toBe('Hello');
    expect(withAsk('Rich interiors.', { words: 'Rich interiors.' })).toBe('Rich interiors.');
    expect(withAsk('', { words: 'Redo "Garden": ' })).toBe('Redo "Garden": ');
  });
});
