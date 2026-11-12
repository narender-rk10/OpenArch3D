import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import type { BuildingSpec } from '@openarch3d/spec';
import { PDFArray, PDFDocument, PDFRawStream, type PDFPage } from 'pdf-lib';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const EXAMPLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');

export function fixtureNames(): string[] {
  return readdirSync(EXAMPLES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(EXAMPLES_DIR, entry.name, 'expected')))
    .map((entry) => entry.name)
    .sort();
}

export function load(name: string): BuildingSpec {
  return buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES_DIR, name, 'spec.json'), 'utf8'))));
}

export const PT_PER_MM = 72 / 25.4;

/** The decoded content stream of a page: the operators a printer would actually execute. */
export function pageContent(page: PDFPage): string {
  const contents = page.node.Contents();
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(contents.lookup(i, PDFRawStream));
  } else if (contents instanceof PDFRawStream) {
    streams.push(contents);
  }
  return streams
    .map((stream) => {
      const raw = Buffer.from(stream.contents);
      const flate = stream.dict.toString().includes('FlateDecode');
      return (flate ? inflateSync(raw) : raw).toString('latin1');
    })
    .join('\n');
}

/** Every x,y a tagged shape draws, read back from the finished PDF. */
export function taggedPoints(content: string, tag: string): [number, number][] {
  const start = content.indexOf(`/${tag} BMC`);
  if (start < 0) throw new Error(`No marked content for ${tag}`);
  const end = content.indexOf('EMC', start);
  const body = content.slice(start, end);
  return [...body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

/** All text shown on a page. pdf-lib writes strings as hex. */
export function pageText(content: string): string {
  return [...content.matchAll(/<([0-9A-Fa-f]+)> Tj/g)]
    .map((m) => Buffer.from(m[1]!, 'hex').toString('latin1'))
    .join('\n');
}

export async function open(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}
