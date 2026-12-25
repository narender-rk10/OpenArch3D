/**
 * F-257: the scanned pieces a written room may use, with their true sizes in metres. The files travel beside the
 * walkthrough (`packages/assets/real`); a test keeps this list the same as theirs.
 */
export const REAL_SIZES = {
  sofa: { w: 1.983, h: 0.918, d: 0.943 },
  armchair: { w: 0.928, h: 0.767, d: 0.798 },
  'coffee-table': { w: 0.99, h: 0.399, d: 0.452 },
  'side-table': { w: 0.53, h: 0.706, d: 0.577 },
  'rug-jute': { w: 2.897, h: 0.035, d: 2.277 },
  'rug-grey': { w: 3.219, h: 0.011, d: 2.379 },
  'floor-lamp': { w: 0.38, h: 1.48, d: 0.38 },
  'table-lamp': { w: 0.247, h: 0.387, d: 0.247 },
  bed: { w: 1.84, h: 1.067, d: 2.368 },
  nightstand: { w: 0.42, h: 0.47, d: 0.4 },
  dresser: { w: 1.551, h: 0.856, d: 0.463 },
  wardrobe: { w: 1.78, h: 1.96, d: 0.629 },
  'dining-table': { w: 1.609, h: 0.78, d: 0.946 },
  'dining-chair': { w: 0.491, h: 0.849, d: 0.583 },
  bookcase: { w: 0.822, h: 0.947, d: 0.352 },
  'office-chair': { w: 0.642, h: 0.874, d: 0.677 },
  desk: { w: 1.499, h: 0.762, d: 0.813 },
  cushion: { w: 0.416, h: 0.401, d: 0.173 },
  'cushion-dark': { w: 0.438, h: 0.429, d: 0.164 },
  'art-desert': { w: 0.739, h: 1.016, d: 0.02 },
  'art-lake': { w: 1.149, h: 0.765, d: 0.04 },
  'ceiling-light': { w: 0.393, h: 0.229, d: 0.393 },
  'tv-console': { w: 2.44, h: 0.68, d: 0.52 },
  'plant-tall': { w: 0.587, h: 1.336, d: 0.634 },
  'plant-wide': { w: 0.701, h: 0.841, d: 0.657 },
  'plant-small': { w: 0.167, h: 0.267, d: 0.184 },
  vase: { w: 0.202, h: 0.4, d: 0.202 },
  'vase-wide': { w: 0.218, h: 0.309, d: 0.218 },
  bowl: { w: 0.313, h: 0.094, d: 0.309 },
  books: { w: 0.551, h: 0.237, d: 0.163 },
  pendant: { w: 0.432, h: 0.951, d: 0.432 },
} as const;
export type RealPiece = keyof typeof REAL_SIZES;

/** The pieces a scene's code asks for, so their files can be sent with it. @deterministic */
export function realPiecesIn(code: string): RealPiece[] {
  const names = [...code.matchAll(/\breal\(\s*['"`]([a-z-]+)['"`]/g)].map((m) => m[1]!);
  return [...new Set(names)].filter((name): name is RealPiece => Object.hasOwn(REAL_SIZES, name)).sort();
}
