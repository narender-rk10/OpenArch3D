import { describe, expect, it } from 'vitest';
import { parseChatText, parseInline } from '../web/src/chat-text.js';

describe('chat text', () => {
  it('turns bold and italic marks into styles', () => {
    expect(parseInline('See the **Plan** tab, *roughly*.')).toEqual([{ text: 'See the ' }, { text: 'Plan', bold: true }, { text: ' tab, ' }, { text: 'roughly', italic: true }, { text: '.' }]);
  });

  it('leaves a lone star and multiplication alone', () => {
    expect(parseInline('A 10 * 12 m room')).toEqual([{ text: 'A 10 * 12 m room' }]);
  });

  it('drops marks nested inside a style', () => {
    expect(parseInline('*Add it in the **Marketing** tab.*')).toEqual([{ text: 'Add it in the Marketing tab.', italic: true }]);
  });

  it('reads headings, paragraphs and lists, and joins nested items into one list', () => {
    expect(parseChatText('### Next\nFirst line\nsecond line\n\n* one\n  * two\n\n1. three')).toEqual([
      { kind: 'heading', parts: [{ text: 'Next' }] },
      { kind: 'paragraph', parts: [{ text: 'First line\nsecond line' }] },
      { kind: 'list', ordered: false, items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { kind: 'list', ordered: true, items: [[{ text: 'three' }]] },
    ]);
  });

  it('keeps markup as plain text, because nothing is rendered as HTML', () => {
    expect(parseChatText('<img src=x onerror=alert(1)>')).toEqual([{ kind: 'paragraph', parts: [{ text: '<img src=x onerror=alert(1)>' }] }]);
  });
});
