/** F-269: the models of placed furniture for the 3D editor. Each file is loaded once and shown as many times as it stands. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const files = new Map<string, Promise<THREE.Group | null>>();

/** A model by its address, or null when it cannot be read: its box is then all there is to see. */
export function furnitureModel(src: string): Promise<THREE.Group | null> {
  let file = files.get(src);
  if (!file) {
    file = loader
      .loadAsync(`/api/furniture/model?src=${encodeURIComponent(src)}`)
      .then((gltf) => {
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.raycast = () => undefined;
        });
        return gltf.scene;
      })
      .catch(() => {
        files.delete(src);
        return null;
      });
    files.set(src, file);
  }
  return file;
}
