import { readFileSync } from 'node:fs';

/**
 * F-257: furniture scanned from real products, and real plants and vases, for the walkthrough. Sources and
 * licences: `real/SOURCES.md`; made by `scripts/make-real-pieces.mjs`. Not for the browser: it reads files.
 */
const DIR = new URL('../real/', import.meta.url);

/** Metres. Every piece stands on the floor with its middle at the origin and its back to +z; a ceiling light hangs from it. */
export type RealSize = { w: number; h: number; d: number };
export const REAL_PIECES = JSON.parse(readFileSync(new URL('pieces.json', DIR), 'utf8')) as Record<string, RealSize>;

/** What a walkthrough calls a piece's file. */
export const realSrc = (piece: string) => `/real/${piece}.glb`;

export function readReal(src: string): Uint8Array | null {
  const piece = /^\/real\/([a-z-]+)\.glb$/.exec(src)?.[1];
  return piece && Object.hasOwn(REAL_PIECES, piece) ? new Uint8Array(readFileSync(new URL(`${piece}.glb`, DIR))) : null;
}

/** Shown with every walkthrough that has these pieces in it, as their licence asks. */
export const REAL_CREDIT = 'Furniture models: Amazon Berkeley Objects (c) Amazon.com, CC BY 4.0, reduced in size. Plants and vases: Poly Haven, CC0.';
