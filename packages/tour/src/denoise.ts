/**
 * A guided denoiser for path-traced photos, after the edge-avoiding à-trous wavelet filter (Dammertz
 * et al. 2010) that SVGF and most production denoisers build on. The view is drawn once more as
 * guides: each surface's own colour (albedo), and its normal and distance. The noisy picture is
 * divided by the albedo, so what is smoothed is light alone; the light is smoothed over widening
 * steps, but never across an edge, a corner or a jump in distance; and the albedo is put back, so
 * a floor's grain and a fabric's weave stay as sharp as they were drawn.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/** Steps of 1, 2, 4, 8 and 16 pixels: a 5×5 kernel that reaches 81 pixels across. */
const PASSES = 5;

const vertexShader = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** Normal (view space) and distance from the eye, for every opaque surface. */
const guideMaterial = () =>
  new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal; varying float vDepth;
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      void main() {
        #include <beginnormal_vertex>
        #include <morphnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <defaultnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vNormal = normalize(transformedNormal);
        vDepth = -mvPosition.z;
      }`,
    fragmentShader: `
      varying vec3 vNormal; varying float vDepth;
      void main() {
        vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
        gl_FragColor = vec4(n, vDepth);
      }`,
    side: THREE.DoubleSide,
  });

/** One step of the filter. `mode` 0 divides by albedo first, 2 multiplies it back after, 1 neither. */
const stepMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: {
      colour: { value: null },
      albedo: { value: null },
      guide: { value: null },
      texel: { value: new THREE.Vector2() },
      stepWidth: { value: 1 },
      mode: { value: 1 },
      lightSigma: { value: 4 },
    },
    vertexShader,
    fragmentShader: `
      uniform sampler2D colour; uniform sampler2D albedo; uniform sampler2D guide;
      uniform vec2 texel; uniform float stepWidth; uniform int mode; uniform float lightSigma;
      varying vec2 vUv;
      const float kernel[3] = float[3](0.375, 0.25, 0.0625);
      vec3 light(vec2 uv) {
        vec3 c = texture2D(colour, uv).rgb;
        if (mode == 0) c /= max(texture2D(albedo, uv).rgb, vec3(0.03));
        return c;
      }
      float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      void main() {
        vec4 g = texture2D(guide, vUv);
        bool open = g.w <= 0.0;
        // Sky, and what is seen through glass, have no surface in the guides: they are smoothed only
        // among themselves, by brightness, and never divided by an albedo.
        vec3 centre = open ? texture2D(colour, vUv).rgb : light(vUv);
        float lc = luma(centre);
        vec3 sum = vec3(0.0);
        float weights = 0.0;
        for (int x = -2; x <= 2; x++) {
          for (int y = -2; y <= 2; y++) {
            vec2 uv = vUv + vec2(float(x), float(y)) * texel * stepWidth;
            vec4 q = texture2D(guide, uv);
            if ((q.w <= 0.0) != open) continue;
            vec3 c = open ? texture2D(colour, uv).rgb : light(uv);
            float k = kernel[abs(x)] * kernel[abs(y)];
            // Not round a corner, not across a step in depth, and less where the light differs a lot.
            float wn = open ? 1.0 : pow(max(0.0, dot(g.xyz, q.xyz)), 64.0);
            float wz = open ? 1.0 : exp(-abs(g.w - q.w) / (0.02 * g.w * stepWidth + 1e-3));
            float wl = exp(-abs(lc - luma(c)) / (lightSigma * sqrt(stepWidth) * (lc + 0.05) + 1e-4));
            float w = k * wn * wz * wl;
            sum += c * w;
            weights += w;
          }
        }
        vec3 filtered = weights > 0.0 ? sum / weights : centre;
        if (mode == 2 && !open) filtered *= max(texture2D(albedo, vUv).rgb, vec3(0.03));
        gl_FragColor = vec4(filtered, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });

export interface GuidedDenoiser {
  /** Draw the guides for this view at this size. Call once, before the first `run`. */
  prepare(scene: THREE.Scene, camera: THREE.Camera, width: number, height: number): void;
  /** The noisy picture, cleaned, as a texture of linear light. */
  run(noisy: THREE.Texture): THREE.Texture;
  dispose(): void;
}

export function createGuidedDenoiser(renderer: THREE.WebGLRenderer): GuidedDenoiser {
  const options = { type: THREE.HalfFloatType, depthBuffer: false } as const;
  const albedo = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const guide = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType });
  const ping = new THREE.WebGLRenderTarget(1, 1, options);
  const pong = new THREE.WebGLRenderTarget(1, 1, options);
  const guides = guideMaterial();
  const step = stepMaterial();
  const quad = new FullScreenQuad(step);
  const swapped = new Map<THREE.Material, THREE.MeshBasicMaterial>();

  return {
    prepare(scene, camera, width, height) {
      for (const target of [albedo, guide, ping, pong]) target.setSize(width, height);
      const hidden: THREE.Object3D[] = [];
      const materials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
      // Glass and other see-through surfaces are left out of the guides, so the view through a
      // window is not smoothed as if it were the pane.
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        const material = mesh.material as THREE.MeshStandardMaterial;
        if (Array.isArray(mesh.material) || material.transparent || (material as unknown as THREE.ShaderMaterial).isShaderMaterial) {
          mesh.visible = false;
          hidden.push(mesh);
          return;
        }
        materials.set(mesh, mesh.material);
        let flat = swapped.get(material);
        if (!flat) {
          flat = new THREE.MeshBasicMaterial({ color: material.color ?? new THREE.Color(1, 1, 1), map: material.map ?? null, side: material.side, toneMapped: false, vertexColors: material.vertexColors });
          swapped.set(material, flat);
        }
        mesh.material = flat;
      });
      const { background, fog, overrideMaterial } = scene;
      const clear = renderer.getClearColor(new THREE.Color());
      const alpha = renderer.getClearAlpha();
      scene.background = null;
      scene.fog = null;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(albedo);
      renderer.clear();
      renderer.render(scene, camera);
      scene.overrideMaterial = guides;
      renderer.setRenderTarget(guide);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      scene.overrideMaterial = overrideMaterial;
      scene.background = background;
      scene.fog = fog;
      renderer.setClearColor(clear, alpha);
      for (const [mesh, material] of materials) mesh.material = material;
      for (const mesh of hidden) mesh.visible = true;
    },
    run(noisy) {
      step.uniforms.albedo!.value = albedo.texture;
      step.uniforms.guide!.value = guide.texture;
      (step.uniforms.texel!.value as THREE.Vector2).set(1 / albedo.width, 1 / albedo.height);
      let source: THREE.Texture = noisy;
      let target = ping;
      for (let i = 0; i < PASSES; i++) {
        step.uniforms.colour!.value = source;
        step.uniforms.stepWidth!.value = 2 ** i;
        step.uniforms.mode!.value = i === 0 ? 0 : i === PASSES - 1 ? 2 : 1;
        // Wide steps smooth less, so that only noise, not shading, is taken out.
        // Tight enough that the edge of a patch of sunlight stays an edge.
        step.uniforms.lightSigma!.value = i === 0 ? 2.4 : 1.1;
        renderer.setRenderTarget(target);
        quad.render(renderer);
        source = target.texture;
        target = target === ping ? pong : ping;
      }
      renderer.setRenderTarget(null);
      return source;
    },
    dispose() {
      for (const target of [albedo, guide, ping, pong]) target.dispose();
      guides.dispose();
      step.dispose();
      quad.dispose();
      for (const material of swapped.values()) material.dispose();
    },
  };
}
