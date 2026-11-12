// Physically based sky, sun & moon, day/night cycle, stars, clouds, rain and the ocean.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Water } from 'three/addons/objects/Water.js';
import { makeWaterNormals } from './textures.js';
import { smoothstep, lerp } from './noise.js';

export class Atmosphere {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    this.time = 17.2; // hours, starts at golden hour
    this.speed = 1 / 60; // in-game hours per real second (1 day = 24 min)
    this.weather = 'clear';
    this.rainAmount = 0;

    this.sky = new Sky();
    this.sky.scale.setScalar(20000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 6; u.rayleigh.value = 1.6; u.mieCoefficient.value = 0.005; u.mieDirectionalG.value = 0.82;
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    const sc = this.sun.shadow.camera;
    sc.left = -160; sc.right = 160; sc.top = 160; sc.bottom = -160; sc.near = 1; sc.far = 1200;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbfd8ff, 0x5a4a32, 0.8);
    scene.add(this.hemi);

    scene.fog = new THREE.FogExp2(0xbfd1e5, 0.0009);

    // stars
    const N = 4000, pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const v = new THREE.Vector3().randomDirection();
      v.y = Math.abs(v.y);
      v.multiplyScalar(9000);
      pos.set([v.x, v.y, v.z], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
    this.stars = new THREE.Points(sg, this.starMat);
    scene.add(this.stars);

    // moon
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(120, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0xf4f1e6, fog: false, transparent: true }));
    scene.add(this.moon);

    // clouds: a big soft billboard sprite layer
    this.clouds = new THREE.Group();
    const cloudTex = this._cloudTexture();
    this.cloudMat = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false, opacity: 0.85 });
    for (let i = 0; i < 90; i++) {
      const s = new THREE.Sprite(this.cloudMat);
      const a = Math.random() * Math.PI * 2, r = 600 + Math.random() * 3500;
      s.position.set(Math.cos(a) * r, 380 + Math.random() * 260, Math.sin(a) * r);
      const k = 350 + Math.random() * 700;
      s.scale.set(k, k * 0.45, 1);
      this.clouds.add(s);
    }
    scene.add(this.clouds);

    // rain
    const RN = 14000, rp = new Float32Array(RN * 6);
    for (let i = 0; i < RN; i++) {
      const x = (Math.random() - 0.5) * 120, y = Math.random() * 70, z = (Math.random() - 0.5) * 120;
      rp.set([x, y, z, x + 0.05, y - 0.9, z], i * 6);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaec4d8, transparent: true, opacity: 0.45 }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);

    // ocean with real reflections
    this.water = new Water(new THREE.PlaneGeometry(12000, 12000), {
      textureWidth: 1024, textureHeight: 1024,
      waterNormals: makeWaterNormals(),
      sunDirection: new THREE.Vector3(), sunColor: 0xffffff, waterColor: 0x0b4f66,
      distortionScale: 3.2, fog: true,
    });
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = 0;
    this.water.material.uniforms.size.value = 4;
    scene.add(this.water);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.skyScene = new THREE.Scene();
    this.skyForEnv = new Sky();
    this.skyForEnv.scale.setScalar(1000);
    this.skyScene.add(this.skyForEnv);
    this.lastEnvSun = new THREE.Vector3(0, -2, 0);
    this.sunDir = new THREE.Vector3();
    this.night = 0;
    this.fogBase = 0.0026;
  }

  _cloudTexture() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    for (let i = 0; i < 26; i++) {
      const x = 40 + Math.random() * 176, y = 50 + Math.random() * 40, r = 20 + Math.random() * 34;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  setWeather(w) {
    this.weather = w;
  }

  update(dt, camPos) {
    this.time = (this.time + dt * this.speed + 24) % 24;
    const t = this.time;
    // sun path
    const ang = ((t - 6) / 24) * Math.PI * 2; // 6h sunrise, 18h sunset
    const elev = Math.sin(ang) * 72; // degrees
    const azim = 180 + ((t - 12) / 12) * 120;
    const phi = THREE.MathUtils.degToRad(90 - elev), theta = THREE.MathUtils.degToRad(azim);
    this.sunDir.setFromSphericalCoords(1, phi, theta);
    const day = smoothstep(-6, 8, elev);
    const night = 1 - smoothstep(-10, 2, elev);
    this.night = night;
    const golden = smoothstep(25, 2, elev) * smoothstep(-6, 2, elev);

    const target = this.rainAmount;
    const want = this.weather === 'rain' || this.weather === 'storm' ? 1 : this.weather === 'fog' ? 0.5 : 0;
    this.rainAmount = lerp(target, want, Math.min(1, dt * 0.5));
    const wet = this.rainAmount;

    const u = this.sky.material.uniforms;
    u.sunPosition.value.copy(this.sunDir);
    u.turbidity.value = lerp(5, 18, wet);
    u.rayleigh.value = lerp(1.4 + golden * 1.2, 0.6, wet);
    const ue = this.skyForEnv.material.uniforms;
    for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) ue[k].value = u[k].value;
    ue.sunPosition.value.copy(this.sunDir);

    // light follows the camera so shadows are always crisp nearby
    const lightDir = elev > -4 ? this.sunDir : this.sunDir.clone().negate();
    this.sun.position.copy(camPos).addScaledVector(lightDir, 500);
    this.sun.target.position.copy(camPos);
    const sunCol = new THREE.Color().setHSL(0.09 + day * 0.05, 0.9 - day * 0.55, 0.62 + day * 0.25);
    if (elev > -4) {
      this.sun.color.copy(sunCol);
      this.sun.intensity = lerp(0.0, 2.5, smoothstep(-4, 10, elev)) * lerp(1, 0.25, wet);
    } else {
      this.sun.color.set(0x8fa8ff);
      this.sun.intensity = 0.35 * night * (1 - wet * 0.7);
    }
    this.hemi.intensity = lerp(0.1, 0.55, day) * lerp(1, 0.75, wet);
    this.hemi.color.setHSL(0.6, 0.5, lerp(0.25, 0.75, day));
    this.hemi.groundColor.setHSL(0.08, 0.3, lerp(0.05, 0.3, day));

    // lightning during storms
    this.flash = (this.flash || 0) * Math.exp(-dt * 7);
    this.thunder = false;
    if (this.weather === 'storm' && wet > 0.6 && Math.random() < dt * 0.12) { this.flash = 1; this.thunder = true; }
    this.hemi.intensity += this.flash * 4;

    // fog colour tracks horizon
    const fogDay = new THREE.Color(0xb9cde3).lerp(new THREE.Color(0xf0b089), golden * 0.6);
    const fogNight = new THREE.Color(0x0a0f1c);
    const fogRain = new THREE.Color(0x7a8590);
    const fogCol = fogNight.clone().lerp(fogDay, day).lerp(fogRain.multiplyScalar(lerp(0.15, 1, day)), wet * 0.8);
    this.scene.fog.color.copy(fogCol);
    this.scene.fog.density = lerp(this.fogBase, this.weather === 'fog' ? 0.012 : Math.max(this.fogBase, 0.004), wet);

    this.starMat.opacity = night * (1 - wet);
    this.stars.position.copy(camPos);
    this.moon.position.copy(camPos).addScaledVector(this.sunDir.clone().negate(), 8000);
    this.moon.material.opacity = night * (1 - wet * 0.8);
    this.moon.visible = this.moon.material.opacity > 0.01;
    this.clouds.position.set(camPos.x, 0, camPos.z);
    this.clouds.rotation.y += dt * 0.002;
    this.cloudMat.opacity = lerp(0.65, 0.95, wet);
    this.cloudMat.color.setScalar(lerp(0.12, 1, day) * lerp(1, 0.55, wet));

    // rain follows camera
    this.rain.visible = wet > 0.05 && this.weather !== 'fog';
    if (this.rain.visible) {
      this.rain.material.opacity = 0.45 * wet;
      const p = this.rain.geometry.attributes.position;
      const a = p.array;
      const fall = dt * 38;
      for (let i = 0; i < a.length; i += 6) {
        a[i + 1] -= fall; a[i + 4] -= fall;
        if (a[i + 1] < 0) { const y = 70 + Math.random() * 5; a[i + 1] = y; a[i + 4] = y - 0.9; }
      }
      p.needsUpdate = true;
      this.rain.position.set(camPos.x, camPos.y - 25, camPos.z);
    }

    // ocean
    const wu = this.water.material.uniforms;
    wu.time.value += dt * 0.6;
    wu.sunDirection.value.copy(lightDir);
    wu.sunColor.value.copy(this.sun.color).multiplyScalar(elev > -4 ? 1 : 0.3);
    wu.waterColor.value.setHSL(0.53, 0.8, lerp(0.03, 0.15, day));
    wu.distortionScale.value = lerp(3, 8, wet);
    this.water.position.x = Math.round(camPos.x / 100) * 100;
    this.water.position.z = Math.round(camPos.z / 100) * 100;

    // environment map for reflections, regenerated when the sun moves
    if (this.sunDir.distanceTo(this.lastEnvSun) > 0.03) {
      this.lastEnvSun.copy(this.sunDir);
      if (this.envRT) this.envRT.dispose();
      this.envRT = this.pmrem.fromScene(this.skyScene);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = lerp(0.06, 0.55, day);
    }
    return { night, day, elev, wet };
  }

  get clock() {
    const h = Math.floor(this.time), m = Math.floor((this.time - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
}
