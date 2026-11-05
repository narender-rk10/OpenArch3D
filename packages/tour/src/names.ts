/** Matches compiler-3d's `gltfName`, which the browser cannot import from there: that module uses Node. */
export const gltfNameOf = (id: string) => id.replace(/[:.]/g, '_');
