import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const FONT_FAMILY = 'Brand Sans';

const require = createRequire(import.meta.url);
const WEIGHTS = [400, 600, 700] as const;
/** The ranges Fontsource's own stylesheets use for these two subsets. */
const RANGES = {
  devanagari: 'U+0900-097F,U+1CD0-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF',
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
} as const;

let cached: string | undefined;

/** Noto Sans Devanagari (SIL Open Font License), inline, so output does not depend on installed fonts. */
export function fontFaces(): string {
  cached ??= WEIGHTS.flatMap((weight) =>
    (Object.keys(RANGES) as (keyof typeof RANGES)[]).map((subset) => {
      const path = require.resolve(`@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-${subset}-${weight}-normal.woff2`);
      const data = readFileSync(path).toString('base64');
      return `@font-face{font-family:"${FONT_FAMILY}";font-weight:${weight};font-style:normal;unicode-range:${RANGES[subset]};src:url(data:font/woff2;base64,${data}) format("woff2")}`;
    }),
  ).join('');
  return cached;
}
