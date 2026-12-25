import { fileURLToPath } from 'node:url';

/**
 * The furniture library: 144 models (`library/items/<name>/model.glb` and its thumbnail) that projects
 * name as `/items/<name>/model.glb`. They came with the former 3D editor's code, under the MIT licence in
 * `library/LICENSE.txt`. Not for the browser: it is a path on disk.
 */
export const LIBRARY_DIR = fileURLToPath(new URL('../library/items/', import.meta.url));
