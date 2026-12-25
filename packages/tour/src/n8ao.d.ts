/** The part of N8AO (CC0, no types of its own) that the walkthrough uses. */
declare module 'n8ao' {
  import type { Camera, Color, Scene, WebGLRenderTarget } from 'three';
  import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
  export class N8AOPass extends Pass {
    constructor(scene: Scene, camera: Camera, width: number, height: number);
    configuration: { aoRadius: number; distanceFalloff: number; intensity: number; color: Color; aoSamples: number; denoiseSamples: number; denoiseRadius: number; denoiseIterations: number; halfRes: boolean; gammaCorrection: boolean; screenSpaceRadius: boolean };
    beautyRenderTarget: WebGLRenderTarget;
  }
}
