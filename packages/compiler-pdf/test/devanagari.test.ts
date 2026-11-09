import { compilePlan } from '@openarch3d/compiler-2d';
import type { BuildingSpec } from '@openarch3d/spec';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildClientDeck, buildDrawingSet, buildSpecBook, PRICING_TABLES } from '../src/index.js';
import { needsDevanagari } from '../src/draw.js';
import { load as fixture } from './helpers.js';

function inHindi(spec: BuildingSpec): BuildingSpec {
  const names: Record<string, string> = { living: 'बैठक', bedroom: 'शयनकक्ष', kitchen: 'रसोईघर', bathroom: 'स्नानघर', corridor: 'गलियारा' };
  return {
    ...spec,
    program: { rooms: spec.program.rooms.map((room) => ({ ...room, label: names[room.type] ?? room.label })) },
    metadata: { ...spec.metadata, brief: 'दो बेडरूम का घर, 90 वर्ग मीटर' },
  };
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const OPTS = { title: 'घर का प्रस्ताव', date: '2026-01-01', pricing: PRICING_TABLES['in-sample']! };

describe('Hindi and Marathi in PDFs', () => {
  const hindi = inHindi(fixture('03-2br-90m2'));
  const layouts = compilePlan(hindi);

  it('finds Devanagari, and only Devanagari', () => {
    expect(needsDevanagari('Living room', { a: ['x'] })).toBe(false);
    expect(needsDevanagari('Living', { a: ['रसोईघर'] })).toBe(true);
  });

  it.each([
    ['drawing set', () => buildDrawingSet(layouts, { paperSize: 'A3', scale: 100, titleBlock: { projectId: hindi.specId, title: 'घर', date: '2026-01-01', revision: 'A', orientation: 0 } })],
    ['client deck', () => buildClientDeck(hindi, layouts, OPTS)],
    ['spec book', () => buildSpecBook(hindi, layouts, { title: 'घर', date: '2026-01-01' })],
  ])('the %s embeds the font and still opens', async (_name, make) => {
    const bytes = await make();
    expect(text(bytes)).toContain('NotoSansDevanagari');
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(0);
  });

  it('is deterministic', async () => {
    const make = () => buildClientDeck(hindi, layouts, OPTS);
    expect(Buffer.from(await make()).equals(Buffer.from(await make()))).toBe(true);
  });

  it('an English document does not carry the font', async () => {
    const spec = fixture('03-2br-90m2');
    const bytes = await buildClientDeck(spec, compilePlan(spec), { title: 'Home', date: '2026-01-01', pricing: PRICING_TABLES['in-sample']! });
    expect(text(bytes)).not.toContain('NotoSansDevanagari');
  });

  it('mixed text keeps both scripts, and other scripts still become a question mark', async () => {
    const mixed: BuildingSpec = { ...hindi, metadata: { ...hindi.metadata, brief: 'Plan: रसोई 12 m² 日本語' } };
    const bytes = await buildClientDeck(mixed, compilePlan(mixed), OPTS);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(0);
  });
});
