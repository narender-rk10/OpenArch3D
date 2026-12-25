import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { ProceduralEquirectTexture, WebGLPathTracer } from 'three-gpu-pathtracer';
import { createGuidedDenoiser } from './denoise.js';

/** The cleaned photo, shown with the walkthrough's tone curve and exposure. */
const displayMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D map; varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    toneMapped: true,
    depthTest: false,
    depthWrite: false,
  });

/**
 * A photograph of the current view, path traced: light bounces round the rooms as it does in a
 * real one, so shadows are soft, colour bleeds from the floor onto the walls and glass and floors
 * reflect what is really there. It takes seconds, so it is for pictures, not for walking.
 *
 * The walkthrough's own tricks do not apply here: the sky is a shader, the light round the viewer
 * is a captured map, and trees and lamp fittings are instanced. For the photo the sky becomes a
 * picture of itself, instances become plain meshes, and everything else is put back afterwards.
 */
export interface PhotoOptions {
  /** Light paths per pixel. More is cleaner and slower. */
  samples?: number;
  /**
   * Stop here even if fewer samples are done, so a slow machine still answers. Counted from the
   * first sample: getting the renderer ready is not, as it happens once per page and can take a
   * minute on some graphics drivers.
   */
  maxSeconds?: number;
  /** Only what is near enough to show, such as the viewer's own storey, is traced. */
  keep?: (object: THREE.Object3D) => boolean;
  /** `preparing` while the renderer gets ready, then `tracing` with the share of the photo done. */
  onProgress?: (fraction: number, phase: 'preparing' | 'tracing') => void;
  /** JPEG is a tenth of the size, for sending a photo on; PNG keeps every pixel. */
  type?: 'image/png' | 'image/jpeg';
}

export const PHOTO_DEFAULTS = { samples: 256, maxSeconds: 60 } as const;
/** How many times light may bounce. Four is enough for a room lit through its windows. */
const BOUNCES = 4;
/**
 * The photo is traced at no more than this many pixels, then scaled to the canvas: more costs time
 * and shows little.
 */
const MAX_PIXELS = 1_000_000;
/**
 * Each draw traces one tile of about this many pixels. A graphics card that takes over two seconds
 * on one draw is reset by Windows, and the browser then turns 3D off, so no draw may be long.
 */
const TILE_PIXELS = 40_000;
/** Frame times the tracer aims between, adding tiles to a frame while it is quicker. */
/**
 * A camera indoors by day opens up, because a room lit through its windows is far darker than the
 * street. The walkthrough fakes that with extra light; a photo does it as a camera does.
 */
const PHOTO_EXPOSURE = 3;
const FAST_FRAME_MS = 34;
const SLOW_FRAME_MS = 70;
/** The longest the renderer may take to get ready before the photo is given up. */
const PREPARE_LIMIT_SECONDS = 300;

/**
 * Takes out lone bright specks. With few samples, a light path that happens to escape through a
 * window to the bright sky leaves one pixel far brighter than every pixel round it; such a pixel
 * becomes the brightest of its neighbours. Real highlights are larger than a pixel, so they stay.
 */
const despeckleMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, texel: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      uniform sampler2D map; uniform vec2 texel; varying vec2 vUv;
      float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      void main(){
        vec4 centre = texture2D(map, vUv);
        vec4 brightest = vec4(0.0);
        float most = 0.0;
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
          if (x == 0 && y == 0) continue;
          vec4 c = texture2D(map, vUv + vec2(float(x), float(y)) * texel);
          float l = luma(c.rgb);
          if (l > most) { most = l; brightest = c; }
        }
        gl_FragColor = luma(centre.rgb) > most * 1.5 + 0.02 ? vec4(brightest.rgb, centre.a) : centre;
      }`,
    depthTest: false,
    depthWrite: false,
  });

/** The sky as an image, matching the walkthrough's sky but without its sun, which is a light of its own. */
function skyTexture(): ProceduralEquirectTexture {
  const texture = new ProceduralEquirectTexture(512, 256);
  const horizon = new THREE.Color(0.86, 0.91, 0.95).convertSRGBToLinear();
  const zenith = new THREE.Color(0.32, 0.56, 0.86).convertSRGBToLinear();
  const ground = new THREE.Color(0.32, 0.36, 0.3).convertSRGBToLinear();
  // Brighter than the walkthrough's sky, because here it is the only light from outside besides the sun.
  const SKY_STRENGTH = 2.4;
  texture.generationCallback = (polar, _uv, _coord, color) => {
    const up = Math.cos(polar.phi);
    if (up < 0) color.copy(ground).multiplyScalar(0.6);
    else color.copy(horizon).lerp(zenith, Math.pow(up, 0.55)).multiplyScalar(SKY_STRENGTH);
  };
  texture.update();
  return texture;
}

/** Take the photo on the renderer's canvas, and return it as an image file. */
export async function takePhoto(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, opts: PhotoOptions = {}): Promise<Blob> {
  const samples = opts.samples ?? PHOTO_DEFAULTS.samples;
  const maxSeconds = opts.maxSeconds ?? PHOTO_DEFAULTS.maxSeconds;
  const undo: (() => void)[] = [];
  const hide = (object: THREE.Object3D) => {
    object.visible = false;
    undo.push(() => {
      object.visible = true;
    });
  };

  // What a path tracer cannot draw, or should not: labels, lines, dust, the shader sky, and
  // anything the caller leaves out. Instances become meshes of their own.
  const extra = new THREE.Group();
  extra.name = 'photo-instances';
  const dimmed = new Set<THREE.Material>();
  scene.traverse((object) => {
    if (!object.visible || object === extra) return;
    const kind = object as THREE.Object3D & { isSprite?: boolean; isPoints?: boolean; isLine?: boolean; isMesh?: boolean; isInstancedMesh?: boolean };
    const material = (object as THREE.Mesh).material as THREE.Material | undefined;
    if (kind.isSprite || kind.isPoints || kind.isLine || (kind.isMesh && (material as THREE.ShaderMaterial | undefined)?.isShaderMaterial)) {
      hide(object);
      return;
    }
    if (opts.keep && kind.isMesh && !opts.keep(object)) {
      hide(object);
      return;
    }
    // A small glowing surface, such as a lamp shade, is found only by chance, and each chance find
    // leaves a bright speck. The lamp's light comes from its light, so here the shade does not glow.
    const glowing = material as THREE.MeshStandardMaterial | undefined;
    if (kind.isMesh && glowing?.emissive && glowing.emissiveIntensity > 0 && glowing.emissive.getHex() !== 0 && !dimmed.has(glowing)) {
      const was = glowing.emissiveIntensity;
      dimmed.add(glowing);
      glowing.emissiveIntensity = 0;
      undo.push(() => {
        glowing.emissiveIntensity = was;
      });
    }
    if (kind.isInstancedMesh) {
      const instanced = object as THREE.InstancedMesh;
      instanced.updateWorldMatrix(true, false);
      const matrix = new THREE.Matrix4();
      for (let i = 0; i < instanced.count; i++) {
        instanced.getMatrixAt(i, matrix);
        // A hidden instance is scaled to nothing.
        if (Math.abs(matrix.determinant()) < 1e-9) continue;
        const copy = new THREE.Mesh(instanced.geometry, instanced.material);
        copy.matrixAutoUpdate = false;
        copy.matrix.multiplyMatrices(instanced.matrixWorld, matrix);
        extra.add(copy);
      }
      hide(object);
    }
  });
  scene.add(extra);
  extra.updateMatrixWorld(true);

  const sky = skyTexture();
  const { environment, background, fog, environmentIntensity } = scene;
  scene.environment = sky;
  scene.environmentIntensity = 1;
  scene.background = sky;
  scene.fog = null;
  undo.push(() => {
    scene.environment = environment;
    scene.environmentIntensity = environmentIntensity;
    scene.background = background;
    scene.fog = fog;
  });

  const tracer = new WebGLPathTracer(renderer);
  tracer.renderToCanvas = false;
  tracer.rasterizeScene = false;
  tracer.minSamples = 0;
  tracer.renderDelay = 0;
  tracer.fadeDuration = 0;
  tracer.bounces = BOUNCES;
  tracer.filterGlossyFactor = 0.5;
  const drawn = renderer.getDrawingBufferSize(new THREE.Vector2());
  tracer.renderScale = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, drawn.x * drawn.y)));
  const tiles = Math.max(1, Math.ceil(Math.sqrt((drawn.x * drawn.y * tracer.renderScale ** 2) / TILE_PIXELS)));
  tracer.tiles.set(tiles, tiles);
  // Guided by each surface's colour, normal and distance, so the noise goes and the detail stays.
  const denoiser = createGuidedDenoiser(renderer);
  let guided = false;
  const display = displayMaterial();
  const quad = new FullScreenQuad(display);
  const despeckle = despeckleMaterial();
  const despeckleQuad = new FullScreenQuad(despeckle);
  const clean = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

  try {
    camera.updateMatrixWorld();
    // Building the search tree on this thread pauses the page for a moment; the async build needs a worker file, which a one-file tour does not have.
    opts.onProgress?.(0, 'preparing');
    await new Promise((done) => requestAnimationFrame(done));
    tracer.setScene(scene, camera);
    const exposure = renderer.toneMappingExposure;
    const show = () => {
      const source = tracer.target;
      if (clean.width !== source.width || clean.height !== source.height) clean.setSize(source.width, source.height);
      despeckle.uniforms.map!.value = source.texture;
      (despeckle.uniforms.texel!.value as THREE.Vector2).set(1 / source.width, 1 / source.height);
      renderer.setRenderTarget(clean);
      despeckleQuad.render(renderer);
      renderer.setRenderTarget(null);
      if (!guided) {
        denoiser.prepare(scene, camera, source.width, source.height);
        guided = true;
      }
      display.uniforms.map!.value = denoiser.run(clean.texture);
      renderer.toneMappingExposure = exposure * PHOTO_EXPOSURE;
      quad.render(renderer);
      renderer.toneMappingExposure = exposure;
    };
    const asked = performance.now();
    let started = 0;
    let lost = false;
    const onLost = () => {
      lost = true;
    };
    renderer.domElement.addEventListener('webglcontextlost', onLost);
    undo.push(() => renderer.domElement.removeEventListener('webglcontextlost', onLost));
    let perFrame = 1;
    let lastFrame = performance.now();
    await new Promise<void>((done, fail) => {
      const step = () => {
        if (lost) {
          fail(new Error('the graphics card stopped. Reload the page, and try a smaller window'));
          return;
        }
        // As many tiles a frame as keep the page smooth, so a fast card finishes sooner and a slow one is never pushed too hard.
        const now = performance.now();
        const frameMs = now - lastFrame;
        lastFrame = now;
        if (frameMs < FAST_FRAME_MS) perFrame = Math.min(perFrame + 1, tiles * tiles * 2);
        else if (frameMs > SLOW_FRAME_MS) perFrame = Math.max(1, Math.floor(perFrame / 2));
        for (let i = 0; i < perFrame && tracer.samples < samples; i++) tracer.renderSample();
        // `isCompiling` is real but missing from the library's typings.
        if ((tracer as unknown as { isCompiling: boolean }).isCompiling || tracer.samples === 0) {
          if ((now - asked) / 1000 > PREPARE_LIMIT_SECONDS) {
            fail(new Error('the graphics card took too long to get ready'));
            return;
          }
          opts.onProgress?.(0, 'preparing');
        } else {
          started ||= now;
          const elapsed = (now - started) / 1000;
          // The photo builds up on screen as it is taken.
          show();
          opts.onProgress?.(Math.min(1, Math.max(tracer.samples / samples, elapsed / maxSeconds)), 'tracing');
          if (tracer.samples >= samples || elapsed >= maxSeconds) {
            done();
            return;
          }
        }
        requestAnimationFrame(step);
      };
      step();
    });
    show();
    return await new Promise<Blob>((done, fail) => renderer.domElement.toBlob((blob) => (blob ? done(blob) : fail(new Error('The photo could not be saved.'))), opts.type ?? 'image/png', 0.92));
  } finally {
    tracer.dispose();
    quad.dispose();
    display.dispose();
    denoiser.dispose();
    despeckleQuad.dispose();
    despeckle.dispose();
    clean.dispose();
    sky.dispose();
    scene.remove(extra);
    for (const step of undo.reverse()) step();
  }
}
