// OpenArch3D World — an endless open world to walk, fly, drive and build in.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { World, CHUNK, CITY_H, ROAD } from './world.js';
import { Atmosphere } from './sky.js';
import { Voxels, BLOCKS } from './voxels.js';
import { ObjectManager } from './objects.js';
import { Physics, Car, Traffic, Pedestrians, Sound } from './vehicles.js';
import * as store from './storage.js';
import { voxelRaycast } from './grid.js';

const $ = (id) => document.getElementById(id);

// ---------------- renderer ----------------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.15, 22000);
camera.rotation.order = 'YXZ';

const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.6, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------------- systems ----------------
const settings = loadSettings();
let world = new World(scene, settings.seed);
world.renderDistance = settings.dist;
const atmo = new Atmosphere(renderer, scene);
atmo.time = settings.time ?? 17.2;
const voxels = new Voxels(scene);
const objects = new ObjectManager(scene);
const physics = new Physics(world, voxels, objects);
const sound = new Sound();
const traffic = new Traffic(scene, world, objects);
const peds = new Pedestrians(scene, world);
// traffic and people stop for, and turn away from, whatever you build in their way
traffic.physics = physics;
peds.physics = physics;
applySettings();

// ---------------- player state ----------------
const player = {
  pos: new THREE.Vector3(0, CITY_H, 26),
  vel: new THREE.Vector3(),
  yaw: Math.PI, pitch: -0.05,
  mode: 'walk', // walk | fly | drive
  onGround: false,
  car: null, carCam: 0, camYaw: 0, camPitch: 0.25,
};
const EYE = 1.65;
const keys = {};
let locked = false;
let hotbar = ['grass', 'planks', 'glass', 'brick', 'glow', 'car', 'palm', 'house', 'lamp'];
let slot = 0;
let rotation = 0, scale = 1, brush = 1;
let uiHidden = false;
const undo = [], redo = [];

// ---------------- helpers ----------------
function toast(msg, ms = 1600) {
  const t = $('toast');
  t.textContent = msg; t.style.opacity = 1;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.opacity = 0), ms);
}
function isBlock(id) { return !!voxels.def[id]; }
function itemName(id) {
  if (isBlock(id)) return voxels.def[id].name;
  return objects.catalog.get(id)?.name ?? id;
}
function blockIcon(id, size = 38) {
  const c = document.createElement('canvas'); c.width = c.height = 16;
  c.getContext('2d').drawImage(voxels.icons[id], 0, 0);
  c.style.width = c.style.height = size + 'px';
  return c;
}

// ---------------- hotbar & inventory ----------------
function drawHotbar() {
  const hb = $('hotbar');
  hb.innerHTML = '';
  hotbar.forEach((id, i) => {
    const d = document.createElement('div');
    d.className = 'slot' + (i === slot ? ' sel' : '');
    if (id && isBlock(id)) d.appendChild(blockIcon(id));
    else if (id) d.append(objects.catalog.get(id)?.icon ?? '❓');
    const n = document.createElement('span'); n.className = 'n'; n.textContent = i + 1; d.appendChild(n);
    d.onclick = () => selectSlot(i);
    hb.appendChild(d);
  });
  const sn = $('slotName');
  sn.textContent = hotbar[slot] ? itemName(hotbar[slot]) + (isBlock(hotbar[slot]) && brush > 1 ? ` · brush ${brush}` : '') : '';
  sn.style.opacity = 1;
  clearTimeout(drawHotbar.h); drawHotbar.h = setTimeout(() => (sn.style.opacity = 0), 1800);
  refreshGhost();
}
function selectSlot(i) { slot = (i + 9) % 9; drawHotbar(); }

let invTab = 'Blocks';
function drawInventory() {
  const groups = ['Blocks', ...new Set([...objects.catalog.values()].map((c) => c.group))];
  const tabs = $('inv').querySelector('.tabs');
  tabs.innerHTML = '';
  for (const g of groups) {
    const b = document.createElement('button');
    b.textContent = g; b.className = g === invTab ? 'on' : '';
    b.onclick = () => { invTab = g; drawInventory(); };
    tabs.appendChild(b);
  }
  const items = $('inv').querySelector('.items');
  items.innerHTML = '';
  const list = invTab === 'Blocks' ? BLOCKS.map((b) => ({ id: b.id, name: b.name, block: true })) : [...objects.catalog.values()].filter((c) => c.group === invTab);
  for (const it of list) {
    const d = document.createElement('div'); d.className = 'item';
    const ic = document.createElement('div'); ic.className = 'ic';
    if (it.block) ic.appendChild(blockIcon(it.id, 40)); else ic.textContent = it.icon;
    d.append(ic, it.name);
    d.onclick = () => { hotbar[slot] = it.id; drawHotbar(); toast(`${it.name} → slot ${slot + 1}`); };
    items.appendChild(d);
  }
}
function toggleInventory(show = $('inv').classList.contains('hidden')) {
  $('inv').classList.toggle('hidden', !show);
  if (show) { drawInventory(); document.exitPointerLock(); $('menu').classList.add('hidden'); }
  else lock();
}

// ---------------- pointer lock & menu ----------------
function lock() { sound.init(); canvas.requestPointerLock?.()?.catch?.(() => {}); }
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  const invOpen = !$('inv').classList.contains('hidden');
  $('menu').classList.toggle('hidden', locked || invOpen);
  if (!locked) for (const k in keys) keys[k] = false;
  if (!locked && !invOpen) syncMenu();
});
$('play').onclick = () => { $('menu').classList.add('hidden'); lock(); };
canvas.addEventListener('click', () => { if (!locked && $('inv').classList.contains('hidden')) lock(); });
$('invClose').onclick = () => toggleInventory(false);

// ---------------- input ----------------
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Tab') { e.preventDefault(); toggleInventory(); return; }
  if (!locked) return;
  keys[e.code] = true;
  if (e.repeat) return;
  if (e.code.startsWith('Digit') && e.code !== 'Digit0') selectSlot(+e.code.slice(5) - 1);
  switch (e.code) {
    case 'KeyV': if (player.mode !== 'drive') setMode(player.mode === 'walk' ? 'fly' : 'walk'); break;
    case 'KeyF': toggleVehicle(); break;
    case 'KeyR': rotation += (e.shiftKey ? -1 : 1) * Math.PI / 4; refreshGhost(); break;
    case 'BracketRight': scale = Math.min(20, +(scale * 1.25).toFixed(3)); toast(`Scale ×${scale.toFixed(2)}`); refreshGhost(); break;
    case 'BracketLeft': scale = Math.max(0.1, +(scale / 1.25).toFixed(3)); toast(`Scale ×${scale.toFixed(2)}`); refreshGhost(); break;
    case 'KeyB': brush = brush === 1 ? 3 : brush === 3 ? 5 : 1; toast(`Brush ${brush}×${brush}×${brush}`); break;
    case 'KeyZ': doUndo(); break;
    case 'KeyY': doRedo(); break;
    case 'KeyT': atmo.time = (atmo.time + 1) % 24; toast(`Time ${atmo.clock}`); break;
    case 'KeyM': $('bigmap').classList.toggle('hidden'); break;
    case 'KeyH': sound.horn(); break;
    case 'KeyO': uiHidden = !uiHidden; for (const id of ['hud', 'mode', 'cross', 'hotbar', 'minimap', 'slotName']) $(id).classList.toggle('hidden', uiHidden); break;
    case 'KeyP': photo(); break;
    case 'KeyC': if (player.mode === 'drive') player.carCam = (player.carCam + 1) % 3; break;
  }
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('mousemove', (e) => {
  if (!locked) return;
  const s = 0.0022 * (camera.fov / 75);
  if (player.mode === 'drive') {
    player.camYaw -= e.movementX * s; player.camPitch = THREE.MathUtils.clamp(player.camPitch + e.movementY * s, -0.2, 1.2);
    player.lastMouse = performance.now();
  } else {
    player.yaw -= e.movementX * s;
    player.pitch = THREE.MathUtils.clamp(player.pitch - e.movementY * s, -1.55, 1.55);
  }
});
addEventListener('wheel', (e) => { if (locked) selectSlot(slot + Math.sign(e.deltaY)); }, { passive: true });
let mouseDown = -1, repeatAt = 0;
canvas.addEventListener('mousedown', (e) => {
  if (!locked) return;
  mouseDown = e.button; repeatAt = performance.now() + 280;
  action(e.button);
});
addEventListener('mouseup', () => { mouseDown = -1; });
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
});

// ---------------- modes & vehicles ----------------
function setMode(m) {
  player.mode = m;
  player.vel.set(0, 0, 0);
  $('mode').textContent = { walk: '🚶 WALK', fly: '🕊️ FLY', drive: '🚗 DRIVE' }[m];
  $('speedo').classList.toggle('hidden', m !== 'drive');
  $('cross').classList.toggle('hidden', m === 'drive' || uiHidden);
  refreshGhost();
}

const STYLE_TO_TYPE = { sedan: 'car', sports: 'sports', suv: 'suv', truck: 'truck', bus: 'bus' };
function toggleVehicle() {
  if (player.mode === 'drive') {
    const car = player.car;
    car.dispose();
    car.item.driving = false;
    objects.refresh(car.item);
    markDirty();
    const side = new THREE.Vector3(Math.cos(car.heading), 0, -Math.sin(car.heading));
    player.pos.copy(car.pos).addScaledVector(side, car.W / 2 + 1.2);
    player.pos.y = physics.groundAt(player.pos.x, player.pos.z, car.pos.y + 1);
    player.yaw = car.heading + Math.PI;
    player.car = null;
    sound.engine(false, 0);
    setMode('walk');
    return;
  }
  const feet = player.pos;
  let item = objects.nearestVehicle(feet, 6);
  if (!item) {
    const tc = traffic.nearest(feet, 6);
    if (tc) {
      traffic.take(tc);
      const type = tc.color === 0xf5c518 && tc.style === 'sedan' ? 'taxi' : STYLE_TO_TYPE[tc.style];
      // keep its paint, so it looks the same after a save and load
      item = objects.add(type, tc.g.position.x, tc.g.position.y, tc.g.position.z, tc.yaw, { group: tc.g, ...(type === 'taxi' ? {} : { color: tc.color }) });
      markDirty();
      toast('You took a car from traffic 😎');
    }
  }
  if (!item) { toast('No vehicle nearby — place one (RMB) or walk up to traffic'); return; }
  item.driving = true;
  player.car = new Car(item, physics, sound);
  player.camYaw = 0;
  setMode('drive');
}

// ---------------- picking & building ----------------
const ray = new THREE.Raycaster();
const center = new THREE.Vector2(0, 0);
const isBlockAt = (x, y, z) => voxels.has(x, y, z);
/**
 * What the crosshair points at. Blocks are found by marching the block grid and objects by a
 * raycast against only the objects along the ray, so neither slows down as the world fills up.
 */
function pickInfo() {
  ray.setFromCamera(center, camera);
  const far = player.mode === 'fly' ? 400 : 14;
  ray.far = far;
  const o = ray.ray.origin, d = ray.ray.direction;
  const block = voxelRaycast([o.x, o.y, o.z], [d.x, d.y, d.z], far, isBlockAt);
  if (block) ray.far = block.dist;
  // objects whose footprint touches the box around the ray
  const ex = o.x + d.x * ray.far, ez = o.z + d.z * ray.far;
  const cx = (o.x + ex) / 2, cz = (o.z + ez) / 2, r = Math.max(Math.abs(ex - o.x), Math.abs(ez - o.z)) / 2 + 2;
  const targets = [...objects.groupsNear(cx, cz, r), ...world.pickablesNear(camera.position.x, camera.position.z, player.mode === 'fly' ? 3 : 1)];
  for (const h of ray.intersectObjects(targets, true)) {
    if (!h.object.visible) continue;
    if (player.car && objects.fromObject(h.object) === player.car.item) continue;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    const obj = objects.fromObject(h.object);
    if (obj) return { kind: 'object', obj, normal: n, point: h.point };
    return { kind: h.object.userData.kind || 'ground', normal: n, point: h.point };
  }
  if (block) {
    const [x, y, z] = block.cell;
    return {
      kind: 'voxel', cell: block.cell, block: voxels.get(x, y, z),
      normal: new THREE.Vector3(...block.normal),
      point: o.clone().addScaledVector(d, block.dist),
    };
  }
  return null;
}

function action(button) {
  if (player.mode === 'drive') return;
  const info = pickInfo();
  if (button === 0) { // break / remove
    if (!info) return;
    if (info.kind === 'voxel') {
      const changes = [];
      forBrush(info.cell, (x, y, z) => { const prev = voxels.remove(x, y, z); if (prev) changes.push([x, y, z, prev, null]); });
      if (changes.length) { pushUndo({ t: 'blocks', changes }); sound.breakIt(); }
    } else if (info.kind === 'object') {
      const data = snapshotObj(info.obj);
      objects.remove(info.obj.id);
      pushUndo({ t: 'objRemove', data }); sound.breakIt();
    }
  } else if (button === 2) { // place
    const id = hotbar[slot];
    if (!id || !info) return;
    if (isBlock(id)) {
      let c;
      if (info.kind === 'voxel') c = [info.cell[0] + Math.round(info.normal.x), info.cell[1] + Math.round(info.normal.y), info.cell[2] + Math.round(info.normal.z)];
      else { const p = info.point.clone().addScaledVector(info.normal, 0.5); c = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]; }
      const changes = [];
      forBrush(c, (x, y, z) => {
        if (blocksPlayer(x, y, z)) return;
        const prev = voxels.get(x, y, z) ?? null;
        voxels.set(x, y, z, id); changes.push([x, y, z, prev, id]);
      });
      if (changes.length) { pushUndo({ t: 'blocks', changes }); sound.place(); }
    } else {
      const p = ghostPos(info);
      // the seed the preview was built from, so what you place is exactly what you saw
      const it = objects.add(id, p.x, p.y, p.z, rotation + (ghost?.userData.faceYaw || 0), { seed: objects.takeSeed() });
      if (scale !== 1) { it.group.scale.setScalar(scale); objects.refresh(it); }
      pushUndo({ t: 'objAdd', data: snapshotObj(it) }); sound.place();
      ghostType = null; refreshGhost(); // the next one gets a fresh look
    }
  } else if (button === 1) { // pick
    if (!info) return;
    if (info.kind === 'voxel') hotbar[slot] = info.block;
    else if (info.kind === 'object') hotbar[slot] = info.obj.type;
    drawHotbar();
  }
}
function forBrush([cx, cy, cz], fn) {
  const r = (brush - 1) / 2;
  for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) fn(cx + x, cy + y, cz + z);
}
function blocksPlayer(x, y, z) {
  if (player.mode !== 'walk') return false;
  const p = player.pos;
  return x + 1 > p.x - 0.3 && x < p.x + 0.3 && z + 1 > p.z - 0.3 && z < p.z + 0.3 && y + 1 > p.y && y < p.y + 1.8;
}
function snapshotObj(it) {
  return { id: it.id, type: it.type, x: it.group.position.x, y: it.group.position.y, z: it.group.position.z, ry: it.group.rotation.y, s: it.group.scale.x, group: it.group, seed: it.seed, color: it.color };
}
function restoreObj(d) {
  const it = objects.add(d.type, d.x, d.y, d.z, d.ry, { id: d.id, group: d.group, seed: d.seed, color: d.color });
  if (d.s !== 1) { it.group.scale.setScalar(d.s); objects.refresh(it); }
}
function pushUndo(a) { undo.push(a); if (undo.length > 500) undo.shift(); redo.length = 0; markDirty(); }
function apply(a, reverse) {
  markDirty();
  if (a.t === 'blocks') {
    for (const [x, y, z, prev, next] of a.changes) {
      const v = reverse ? prev : next;
      if (v) voxels.set(x, y, z, v); else voxels.remove(x, y, z);
    }
  } else if ((a.t === 'objAdd') !== reverse) restoreObj(a.data);
  else objects.remove(a.data.id);
}
function doUndo() { const a = undo.pop(); if (!a) return toast('Nothing to undo'); apply(a, true); redo.push(a); toast('Undo'); }
function doRedo() { const a = redo.pop(); if (!a) return toast('Nothing to redo'); apply(a, false); undo.push(a); toast('Redo'); }

// ghost preview
let ghost = null, ghostType = null;
const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 }));
const placeBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.25, depthWrite: false }));
placeBox.raycast = outline.raycast = () => {};
scene.add(outline, placeBox);
function refreshGhost() {
  const id = hotbar[slot];
  const want = player.mode !== 'drive' && id && !isBlock(id) ? id : null;
  if (want !== ghostType) {
    if (ghost) scene.remove(ghost);
    ghost = want ? objects.ghost(want) : null;
    ghostType = want;
    if (ghost) scene.add(ghost);
  }
  if (ghost) { ghost.scale.setScalar(scale); }
}
function ghostPos(info) {
  const p = info.point.clone();
  if (info.kind === 'voxel' && info.normal.y > 0.5) p.y = info.cell[1] + 1;
  if (keys.AltLeft) { p.x = Math.round(p.x); p.z = Math.round(p.z); }
  return p;
}
function updateGhost() {
  outline.visible = placeBox.visible = false;
  if (ghost) ghost.visible = false;
  if (!locked || player.mode === 'drive') return;
  const info = pickInfo();
  if (!info) return;
  if (info.kind === 'voxel' || info.kind === 'object') {
    if (info.kind === 'voxel') { outline.visible = true; outline.position.set(info.cell[0] + 0.5, info.cell[1] + 0.5, info.cell[2] + 0.5); outline.scale.setScalar(brush); }
  }
  const id = hotbar[slot];
  if (id && isBlock(id)) {
    let c;
    if (info.kind === 'voxel') c = [info.cell[0] + Math.round(info.normal.x), info.cell[1] + Math.round(info.normal.y), info.cell[2] + Math.round(info.normal.z)];
    else { const p = info.point.clone().addScaledVector(info.normal, 0.5); c = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]; }
    placeBox.visible = true; placeBox.position.set(c[0] + 0.5, c[1] + 0.5, c[2] + 0.5); placeBox.scale.setScalar(brush);
  } else if (ghost) {
    ghost.visible = true;
    ghost.position.copy(ghostPos(info));
    // face the player by default
    const face = Math.round(Math.atan2(camera.position.x - ghost.position.x, camera.position.z - ghost.position.z) / (Math.PI / 4)) * (Math.PI / 4);
    ghost.userData.faceYaw = face;
    ghost.rotation.y = rotation + face;
  }
}

// ---------------- movement ----------------
function updateWalk(dt) {
  const fwd = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const wish = new THREE.Vector3();
  if (keys.KeyW) wish.add(fwd); if (keys.KeyS) wish.sub(fwd);
  if (keys.KeyD) wish.add(right); if (keys.KeyA) wish.sub(right);
  if (wish.lengthSq()) wish.normalize();
  const p = player.pos;
  if (player.mode === 'fly') {
    // Q is turbo. Never Ctrl: Ctrl+W, the forward key, closes the browser tab and loses unsaved work.
    const sp = (keys.ShiftLeft || keys.ShiftRight ? 160 : 28) * (keys.KeyQ ? 4 : 1);
    const v = wish.clone();
    const look = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(player.pitch, player.yaw, 0, 'YXZ'));
    if (keys.KeyW || keys.KeyS) v.y = look.y * (keys.KeyW ? 1 : -1);
    if (keys.Space) v.y += 1; if (keys.KeyC) v.y -= 1;
    player.vel.lerp(v.multiplyScalar(sp), Math.min(1, dt * 6));
    p.addScaledVector(player.vel, dt);
    const g = world.surface(p.x, p.z);
    if (p.y < g) p.y = g;
    return;
  }
  const swimming = p.y < -0.6;
  const speed = swimming ? 3.5 : keys.ShiftLeft ? 9.5 : 4.6;
  const accel = player.onGround ? 12 : 3;
  player.vel.x += (wish.x * speed - player.vel.x) * Math.min(1, dt * accel);
  player.vel.z += (wish.z * speed - player.vel.z) * Math.min(1, dt * accel);
  if (swimming) {
    player.vel.y += (keys.Space ? 4 : -1.2) * dt * 3;
    player.vel.y *= Math.exp(-dt * 2);
  } else {
    player.vel.y -= 24 * dt;
    if (keys.Space && player.onGround) { player.vel.y = 8.2; player.onGround = false; }
  }
  p.x += player.vel.x * dt; p.z += player.vel.z * dt;
  physics.collideCircle(p, 0.32, p.y, p.y + 1.8);
  // head bump on blocks
  if (player.vel.y > 0 && voxels.solid(Math.floor(p.x), Math.floor(p.y + 1.9), Math.floor(p.z))) player.vel.y = 0;
  p.y += player.vel.y * dt;
  const g = physics.groundAt(p.x, p.z, p.y - player.vel.y * dt, 0.6);
  if (p.y <= g) { p.y = g; player.vel.y = Math.max(0, player.vel.y); player.onGround = true; }
  else player.onGround = p.y - g < 0.05;
}

function updateCamera(dt) {
  if (player.mode === 'drive') {
    const car = player.car;
    const k = performance.now() - (player.lastMouse || 0) > 1500 ? Math.min(1, dt * 2) : 0;
    player.camYaw += (0 - player.camYaw) * k;
    const yaw = car.heading + player.camYaw;
    const f = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    let target;
    if (player.carCam === 1) { // bonnet
      target = car.pos.clone().addScaledVector(new THREE.Vector3(Math.sin(car.heading), 0, Math.cos(car.heading)), 0.6); target.y += car.H + 0.15;
      camera.position.copy(target);
      camera.rotation.set(-0.05 + car.pitch * -1, car.heading + Math.PI + player.camYaw, 0);
    } else {
      const dist = (player.carCam === 2 ? 22 : car.L + 5.5) + Math.abs(car.speed) * 0.05;
      const h = (player.carCam === 2 ? 9 : 2.2) + player.camPitch * dist * 0.4;
      target = car.pos.clone().addScaledVector(f, -dist); target.y += h;
      const gnd = world.surface(target.x, target.z) + 0.5;
      if (target.y < gnd) target.y = gnd;
      camera.position.lerp(target, Math.min(1, dt * 7));
      camera.lookAt(car.pos.x + f.x * 4, car.pos.y + 1.3, car.pos.z + f.z * 4);
    }
    const fovT = settings.fov + Math.min(25, Math.abs(car.speed) * 0.35) + (keys.ShiftLeft && car.nitro > 0 ? 8 : 0);
    camera.fov += (fovT - camera.fov) * Math.min(1, dt * 3);
    camera.updateProjectionMatrix();
    return;
  }
  const bob = player.mode === 'walk' && player.onGround ? Math.sin(performance.now() / 120) * Math.min(0.06, Math.hypot(player.vel.x, player.vel.z) * 0.008) : 0;
  camera.position.set(player.pos.x, player.pos.y + EYE + bob, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
  const fovT = settings.fov + (keys.ShiftLeft && player.mode === 'walk' ? 6 : 0);
  if (Math.abs(camera.fov - fovT) > 0.05) { camera.fov += (fovT - camera.fov) * Math.min(1, dt * 6); camera.updateProjectionMatrix(); }
}

// ---------------- minimap ----------------
const mm = $('minimap').getContext('2d');
const bm = $('bigmap').getContext('2d');
let mmCache = null, mmAt = new THREE.Vector3(1e9, 0, 0), mmTime = 0;
function terrainColor(x, z) {
  if (world.roadAt(x, z)) return '#3a3b40';
  const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
  if (world.inPlot(cx, cz)) return '#e8b04a';
  if (world.isCity(cx, cz)) {
    const c = world.chunks.get(cx + ',' + cz);
    if (c?.park) return '#4f8f3a';
    return '#c9c2b5';
  }
  const h = world.height(x, z);
  if (h < 0) return h < -12 ? '#0d4f7a' : '#1f7fae';
  if (h < 2.2) return '#e0cf98';
  if (h > 135) return '#f4f6fa';
  if (h > 80) return '#8a857c';
  return h > 40 ? '#3f6e34' : '#5b9a42';
}
function renderMap(ctx, W, H, metersPerPx, at, step) {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  for (let py = 0; py < H; py += step) for (let px = 0; px < W; px += step) {
    const x = at.x + (px - W / 2) * metersPerPx, z = at.z + (py - H / 2) * metersPerPx;
    ctx.fillStyle = terrainColor(x, z);
    ctx.fillRect(px, py, step, step);
  }
}
function drawMarkers(ctx, W, H, mpp, at, size) {
  const P = (x, z) => [W / 2 + (x - at.x) / mpp, H / 2 + (z - at.z) / mpp];
  ctx.fillStyle = '#ffd54a';
  for (const c of traffic.cars) { const [x, y] = P(c.g.position.x, c.g.position.z); ctx.fillRect(x - size, y - size, size * 2, size * 2); }
  ctx.fillStyle = '#ff4fa3';
  for (const it of objects.items.values()) { const [x, y] = P(it.group.position.x, it.group.position.z); ctx.fillRect(x - size * 0.7, y - size * 0.7, size * 1.4, size * 1.4); }
  const pp = player.mode === 'drive' ? player.car.pos : player.pos;
  const yaw = player.mode === 'drive' ? player.car.heading : player.yaw + Math.PI;
  const [x, y] = P(pp.x, pp.z);
  ctx.save(); ctx.translate(x, y); ctx.rotate(-yaw + Math.PI);
  ctx.fillStyle = '#2fd8ff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -size * 4); ctx.lineTo(size * 2.6, size * 3); ctx.lineTo(0, size * 1.6); ctx.lineTo(-size * 2.6, size * 3); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}
function updateMinimap(dt) {
  const at = player.mode === 'drive' ? player.car.pos : player.pos;
  mmTime -= dt;
  if (mmTime <= 0 && (at.distanceTo(mmAt) > 12 || !mmCache)) {
    mmTime = 0.4; mmAt.copy(at);
    renderMap(mm, 400, 400, 1.2, at, 8);
    mmCache = mm.getImageData(0, 0, 400, 400);
  }
  if (mmCache) mm.putImageData(mmCache, (mmAt.x - at.x) / 1.2, (mmAt.z - at.z) / 1.2);
  drawMarkers(mm, 400, 400, 1.2, at, 3);
  mm.fillStyle = '#fff'; mm.font = 'bold 22px sans-serif'; mm.textAlign = 'center'; mm.fillText('N', 200, 26);
  if (!$('bigmap').classList.contains('hidden')) {
    if (!updateMinimap.big || at.distanceTo(updateMinimap.bigAt) > 60) {
      renderMap(bm, 1600, 1100, 3, at, 8);
      updateMinimap.big = bm.getImageData(0, 0, 1600, 1100); updateMinimap.bigAt = at.clone();
    }
    bm.putImageData(updateMinimap.big, (updateMinimap.bigAt.x - at.x) / 3, (updateMinimap.bigAt.z - at.z) / 3);
    drawMarkers(bm, 1600, 1100, 3, at, 4);
    bm.fillStyle = '#fff'; bm.font = 'bold 26px sans-serif'; bm.fillText('MAP — M to close · pink: your objects · yellow: traffic', 30, 46);
  }
}

// ---------------- HUD ----------------
let fps = 60, hudT = 0;
function updateHud(dt, info) {
  fps += (1 / Math.max(dt, 1e-4) - fps) * 0.05;
  hudT -= dt;
  if (hudT > 0) return;
  hudT = 0.15;
  const p = player.mode === 'drive' ? player.car.pos : player.pos;
  const icon = info.wet > 0.5 ? '🌧️' : info.night > 0.5 ? '🌙' : '☀️';
  $('hud').innerHTML =
    `<b>${icon} ${atmo.clock}</b> · ${atmo.weather}<br>` +
    `XYZ ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}<br>` +
    `chunk ${Math.floor(p.x / CHUNK)},${Math.floor(p.z / CHUNK)} · ${world.isCity(Math.floor(p.x / CHUNK), Math.floor(p.z / CHUNK)) ? 'city' : 'wild'}<br>` +
    `blocks <b>${voxels.count}</b> · objects <b>${objects.count}</b><br>` +
    `chunks ${world.chunks.size} · traffic ${traffic.cars.length} · people ${peds.people.length}<br>` +
    `${Math.round(fps)} fps · ${renderer.info.render.calls} draws`;
  // context prompt
  const pr = $('prompt');
  if (player.mode !== 'drive' && (objects.nearestVehicle(player.pos, 6) || traffic.nearest(player.pos, 6))) {
    pr.innerHTML = 'Press <kbd>F</kbd> to drive'; pr.classList.remove('hidden');
  } else if (player.mode === 'drive' && player.car.speed < 1) {
    pr.innerHTML = '<kbd>F</kbd> exit · <kbd>C</kbd> camera · <kbd>Shift</kbd> nitro · <kbd>Space</kbd> drift'; pr.classList.remove('hidden');
  } else pr.classList.add('hidden');
}

// ---------------- save / load ----------------
function serialize() {
  return {
    format: 'openarch3d-world', version: 1, seed: world.seed, time: atmo.time, weather: atmo.weather,
    player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch, mode: player.mode === 'drive' ? 'walk' : player.mode },
    hotbar, voxels: voxels.serialize(), objects: objects.serialize(),
    imports: [...objects.catalog.keys()].filter((k) => k.startsWith('glb:')),
    savedAt: Date.now(),
  };
}
// Every edit bumps `edits`; a save records the count it wrote, so an edit made during a save is not lost.
let edits = 0, savedEdits = 0, saving = Promise.resolve();
function markDirty() { edits++; }
const dirty = () => edits !== savedEdits;
function save(quiet) {
  saving = saving.catch(() => undefined).then(async () => {
    const at = edits;
    await store.put(SLOT, serialize());
    savedEdits = at;
    try { localStorage.removeItem(BACKUP_KEY); } catch { /* storage off */ }
    if (!quiet) toast('World saved 💾');
  });
  return saving.catch((e) => { console.error(e); toast('Could not save: ' + e.message, 3000); });
}
/**
 * A project opened from the studio (`?project=name&model=/artifacts/…`): its model stands on a plot
 * cleared in the middle of the city, and the visit is kept in a save of its own, so the sandbox
 * world is never overwritten by it.
 */
const VISIT = (() => {
  const q = new URLSearchParams(location.search);
  const raw = q.get('model');
  if (!raw) return null;
  try {
    const url = new URL(raw, location.href);
    // Only this site's own model files: the page never fetches from elsewhere.
    if (url.origin !== location.origin || !url.pathname.startsWith('/artifacts/')) return null;
    return { url: url.href, name: (q.get('project') || 'Your project').slice(0, 80) };
  } catch { return null; }
})();
const SLOT = VISIT ? `world:${VISIT.name}` : 'world';
const BACKUP_KEY = VISIT ? `oa3d-world-backup:${VISIT.name}` : 'oa3d-world-backup';
async function loadState(data) {
  if (player.mode === 'drive') toggleVehicle();
  for (const name of data.imports || []) await restoreImport(name);
  if (data.seed !== world.seed) resetWorld(data.seed);
  atmo.time = data.time ?? atmo.time;
  atmo.setWeather(data.weather || 'clear');
  voxels.load(data.voxels || []);
  objects.load(data.objects || []);
  if (data.hotbar) hotbar = data.hotbar;
  if (data.player) { player.pos.set(data.player.x, data.player.y, data.player.z); player.yaw = data.player.yaw; player.pitch = data.player.pitch; setMode(data.player.mode || 'walk'); }
  undo.length = redo.length = 0;
  savedEdits = edits; // what is on screen now matches what was loaded
  drawHotbar();
}
async function load() {
  const d = await store.get(SLOT);
  if (!d) return toast('No saved world yet');
  await loadState(d); toast('World loaded 📂');
}
function resetWorld(seed) {
  traffic.clear(); peds.clear();
  world.reset(seed);
  settings.seed = seed; saveSettings();
  mmCache = null; updateMinimap.big = null;
}
// Save soon after every change, whether or not the mouse is captured.
setInterval(() => { if (dirty()) save(true); }, 10000);
// Leaving the tab (switching away, closing, reloading): start a save while the page is still alive.
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { saveSettings(); if (dirty()) save(true); } });
addEventListener('pagehide', () => { saveSettings(); if (dirty()) save(true); });
// A save started while the page closes may not finish, so also keep a synchronous copy, and ask first.
addEventListener('beforeunload', (e) => {
  saveSettings();
  if (!dirty()) return;
  try { localStorage.setItem(BACKUP_KEY, JSON.stringify(serialize())); } catch { /* too large or storage off */ }
  save(true);
  e.preventDefault();
});
/** A copy left by a page that closed mid-save, if it is newer than the saved world. */
function readBackup(saved) {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    if (!raw) return null;
    const backup = JSON.parse(raw);
    if (backup.format === 'openarch3d-world' && (!saved || (backup.savedAt ?? 0) > (saved.savedAt ?? 0))) return backup;
    localStorage.removeItem(BACKUP_KEY);
  } catch { /* unreadable: ignore */ }
  return null;
}

function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function photo() {
  composer.render();
  canvas.toBlob((b) => download(`world-${Date.now()}.png`, b), 'image/png');
  toast('📸 Photo saved');
}

// ---------------- 3D model import ----------------
const gltf = new GLTFLoader();
const draco = new DRACOLoader();
draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
gltf.setDRACOLoader(draco);
/**
 * Read a .gltf whose buffers and textures are separate files, from the files dropped with it.
 * It is then stored as one self-contained .glb, so it survives a reload like any other import.
 */
async function gltfToGlb(file, companions) {
  const byName = new Map();
  for (const f of companions) byName.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const missing = [];
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(data|blob):/.test(url)) return url;
    const name = decodeURIComponent(url.split(/[\\/]/).pop().split('?')[0]).toLowerCase();
    const found = byName.get(name);
    if (!found) missing.push(name);
    return found ?? url;
  });
  try {
    const loader = new GLTFLoader(manager);
    loader.setDRACOLoader(draco);
    const g = await loader.parseAsync(await file.text(), '');
    if (missing.length) toast(`Missing from the drop: ${[...new Set(missing)].join(', ')}. Drop them together with the .gltf.`, 4000);
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    return await new GLTFExporter().parseAsync(g.scene, { binary: true });
  } finally {
    for (const u of byName.values()) URL.revokeObjectURL(u);
  }
}
async function importModel(name, buffer, persist = true, project = false) {
  const g = await gltf.parseAsync(buffer, '');
  const tpl = g.scene;
  tpl.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tpl);
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const wrap = new THREE.Group();
  // A project's ground is at its own height 0, whatever is dug below it; a dropped model sits on its lowest point.
  tpl.position.sub(new THREE.Vector3(c.x, project ? 0 : box.min.y, c.z));
  wrap.add(tpl);
  wrap.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } });
  const id = (project ? 'project:' : 'glb:') + name;
  if (size.lengthSq() === 0) throw new Error('the model has no visible geometry');
  // A whole project is walked through, not bumped into as one box.
  objects.register({ id, name: name.replace(/\.(glb|gltf)$/i, ''), icon: '🏛️', group: project ? 'Your project' : 'Imported', build: () => wrap.clone(true), collider: project ? null : 'auto' });
  if (persist) await store.put(id, buffer);
  return { id, size };
}
async function restoreImport(id) {
  if (objects.catalog.has(id)) return;
  const buf = await store.get(id);
  if (buf) await importModel(id.slice(4), buf, false);
}
/** Files dropped or chosen together: models, world files, and the .bin/texture files a .gltf needs. */
async function handleFiles(list) {
  const files = [...list];
  const models = files.filter((f) => /\.(glb|gltf|json)$/i.test(f.name));
  if (!models.length) return toast('Drop a .glb, .gltf (with its .bin and textures) or a world .json');
  for (const file of models) {
    try {
      if (/\.json$/i.test(file.name)) {
        const data = JSON.parse(await file.text());
        if (data.format !== 'openarch3d-world') { toast('That JSON is not a world file'); continue; }
        await loadState(data); markDirty(); toast(`Imported ${file.name}`);
        continue;
      }
      const glb = /\.gltf$/i.test(file.name) ? await gltfToGlb(file, files.filter((f) => f !== file)) : await file.arrayBuffer();
      const { id } = await importModel(file.name.replace(/\.gltf$/i, '.glb'), glb);
      hotbar[slot] = id; drawHotbar(); invTab = 'Imported';
      toast(`Imported ${file.name} — right-click to place it (as many as you want)`, 3000);
    } catch (e) { console.error(e); toast(`Could not read ${file.name}: ${e.message}`, 3000); }
  }
}
$('file').multiple = true;
$('file').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.remove('hidden'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.add('hidden'); });
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.add('hidden'); handleFiles(e.dataTransfer.files); });

// ---------------- settings UI ----------------
function loadSettings() {
  const d = { seed: 1337, dist: 10, time: 17.2, dayMin: 24, weather: 'clear', fov: 75, shadow: 4096, bloom: 0.6, exposure: 0.78, res: devicePixelRatio >= 1.75 ? 2 : devicePixelRatio >= 1.25 ? 1.5 : 1, sound: 'on', traffic: 45, peds: 70 };
  try { return { ...d, ...JSON.parse(localStorage.getItem('oa3d-world-settings') || '{}') }; } catch { return d; }
}
function saveSettings() {
  settings.time = atmo.time;
  try { localStorage.setItem('oa3d-world-settings', JSON.stringify(settings)); } catch { /* private mode */ }
}
function applySettings() {
  world.renderDistance = settings.dist;
  atmo.speed = settings.dayMin > 0 ? 24 / (settings.dayMin * 60) : 0;
  atmo.setWeather(settings.weather);
  camera.fov = settings.fov; camera.updateProjectionMatrix();
  const sh = +settings.shadow;
  renderer.shadowMap.enabled = sh > 0;
  atmo.sun.castShadow = sh > 0;
  if (sh > 0 && atmo.sun.shadow.mapSize.x !== sh) { atmo.sun.shadow.mapSize.set(sh, sh); atmo.sun.shadow.map?.dispose(); atmo.sun.shadow.map = null; }
  bloom.strength = settings.bloom;
  renderer.toneMappingExposure = settings.exposure;
  renderer.setPixelRatio(+settings.res); composer.setPixelRatio?.(+settings.res); composer.setSize(innerWidth, innerHeight);
  sound.muted = settings.sound === 'off';
  traffic.max = settings.traffic; traffic.enabled = settings.traffic > 0;
  peds.max = settings.peds; peds.enabled = settings.peds > 0;
  atmo.fogBase = 0.00042;
}
const bind = (id, key, fmt = (v) => v, parse = Number) => {
  const el = $(id), out = $('o' + id.slice(1));
  el.oninput = () => {
    settings[key] = parse(el.value);
    if (key === 'time') atmo.time = settings.time;
    if (out) out.textContent = fmt(settings[key]);
    if (syncing) return; // syncMenu applies everything once at the end
    applySettings(); saveSettings();
  };
};
let syncing = false;
bind('sTime', 'time', (v) => { const h = Math.floor(v), m = Math.floor((v - h) * 60); return `${h}:${String(m).padStart(2, '0')}`; });
bind('sSpeed', 'dayMin', (v) => (v ? v + 'm' : 'frozen'));
bind('sWeather', 'weather', (v) => v, String);
bind('sDist', 'dist', (v) => `${v} (${v * CHUNK * 2}m)`);
bind('sTraffic', 'traffic');
bind('sPeds', 'peds');
bind('sFov', 'fov', (v) => v + '°');
bind('sShadow', 'shadow');
bind('sBloom', 'bloom', (v) => v.toFixed(2));
bind('sExp', 'exposure', (v) => v.toFixed(2));
bind('sRes', 'res');
bind('sSound', 'sound', (v) => v, String);
function syncMenu() {
  settings.time = atmo.time;
  for (const [id, key] of [['sTime', 'time'], ['sSpeed', 'dayMin'], ['sWeather', 'weather'], ['sDist', 'dist'], ['sTraffic', 'traffic'], ['sPeds', 'peds'], ['sFov', 'fov'], ['sShadow', 'shadow'], ['sBloom', 'bloom'], ['sExp', 'exposure'], ['sRes', 'res'], ['sSound', 'sound']]) {
    $(id).value = settings[key];
    syncing = true;
    try { if ($(id).oninput) $(id).dispatchEvent(new Event('input')); } finally { syncing = false; }
  }
  applySettings();
  $('sSeed').value = world.seed;
  $('stats').textContent = `${voxels.count} blocks · ${objects.count} objects · ${world.chunks.size} chunks generated`;
}
$('newWorld').onclick = () => {
  const s = Math.floor(+$('sSeed').value) || Math.floor(Math.random() * 1e6);
  if (player.mode === 'drive') toggleVehicle();
  resetWorld(s);
  player.pos.set(0, CITY_H, 26); player.vel.set(0, 0, 0);
  starter();
  markDirty();
  toast(`New world · seed ${s}`);
};
$('save').onclick = () => save();
$('load').onclick = () => load();
$('export').onclick = () => download(`world-${world.seed}.json`, new Blob([JSON.stringify(serialize())], { type: 'application/json' }));
$('importJson').onclick = () => { $('file').accept = '.json'; $('file').click(); };
$('importGlb').onclick = () => { $('file').accept = '.glb,.gltf,.bin,.png,.jpg,.jpeg,.webp,.ktx2'; $('file').click(); };
$('clearBuild').onclick = () => {
  if (!confirm('Remove every block and object you placed? (Saved games are not touched until you save.)')) return;
  if (player.mode === 'drive') toggleVehicle();
  voxels.clear(); objects.load([]); undo.length = redo.length = 0; markDirty(); syncMenu(); toast('Cleared');
};

// ---------------- start ----------------
function starter() {
  // a sports car waiting on the road next to you, plus a little welcome sign of blocks
  objects.add('sports', 3.4, CITY_H, 36, 0);
  objects.add('patrol', -3.4, CITY_H, 44, Math.PI);
}

const clock = new THREE.Clock();
let elapsed = 0;
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  const focus = player.mode === 'drive' ? player.car.pos : player.pos;
  world.update(focus);

  if (locked || player.mode === 'drive') {
    if (player.mode === 'drive') {
      const r = locked ? player.car.update(dt, keys, atmo.night) : player.car.update(dt, {}, atmo.night);
      player.pos.copy(player.car.pos);
      $('speedo').querySelector('.v').textContent = Math.round(r.kmh);
      $('speedo').querySelector('.bar i').style.width = r.nitro + '%';
    } else updateWalk(dt);
  }
  if (locked && mouseDown >= 0 && performance.now() > repeatAt) { action(mouseDown); repeatAt = performance.now() + 160; }

  const info = atmo.update(dt, camera.position);
  world.setNight(info.night);
  if (atmo.thunder) sound.thunder();
  bloom.strength = settings.bloom * (0.6 + info.night * 1.2);
  traffic.update(dt, focus, player.car);
  peds.update(dt, focus, player.car);
  objects.update(elapsed, dt);
  sound.ambience(info.wet, player.mode === 'fly' ? Math.min(1, player.vel.length() / 80) : 0);

  updateCamera(dt);
  updateGhost();
  updateMinimap(dt);
  updateHud(dt, info);
  renderer.info.reset();
  composer.render();
  requestAnimationFrame(frame);
}

/** Bring the project from the studio: a plot cleared for it, the model on it, and the walker at its edge. */
async function bringProject() {
  $('loading').textContent = `BRINGING ${VISIT.name.toUpperCase()} FROM THE STUDIO…`;
  const response = await fetch(VISIT.url);
  if (!response.ok) throw new Error(`the model did not load (${response.status})`);
  const { id, size } = await importModel(VISIT.name, await response.arrayBuffer(), false, true);
  // The plot reaches past the model on every side, so the city's ring road clears it.
  const plot = world.setPlot(0, 0, Math.max(size.x, size.z) / 2 + 16);
  const item = objects.add(id, plot.x, CITY_H, plot.z, 0);
  if (item) item.temp = true;
  player.pos.set(plot.x, CITY_H, plot.z + plot.half + ROAD);
  player.yaw = 0;
  player.pitch = -0.04;
  // The menu says whose project this is, and that it is a visit kept apart from the sandbox.
  const sub = document.querySelector('#menu .sub');
  if (sub) sub.textContent = `${VISIT.name}, from the studio, stands on the gold plot in the middle of the city. Walk in, fly over it, or take a car round it. This visit is saved on its own; your sandbox world is untouched.`;
  return plot;
}

async function boot() {
  let visit = null;
  if (VISIT) {
    try {
      visit = await bringProject();
    } catch (e) {
      console.error(e);
      toast(`Could not bring ${VISIT.name}: ${e.message}`, 5000);
    }
  }
  // first chunks around spawn
  for (let i = 0; i < 6; i++) world.update(player.pos);
  const saved = await store.get(SLOT).catch(() => null);
  const backup = readBackup(saved);
  if (backup) {
    // the page closed before its last save finished: this copy is newer, so keep it
    await loadState(backup).catch((e) => console.error(e));
    markDirty(); await save(true);
    toast('Welcome back — your last changes were recovered', 3000);
  } else if (saved) { await loadState(saved).catch((e) => console.error(e)); toast('Welcome back — your world was loaded', 2500); }
  else if (!visit) { starter(); markDirty(); }
  if (visit) {
    // Whatever a saved visit says, it starts at the edge of the plot, looking at the project.
    player.pos.set(visit.x, CITY_H, visit.z + visit.half + ROAD);
    player.yaw = 0;
    toast(`${VISIT.name} stands here, in the middle of the city. Walk in, fly over it, or take a car round it.`, 6000);
  }
  player.pos.y = Math.max(player.pos.y, world.surface(player.pos.x, player.pos.z));
  setMode(player.mode);
  drawHotbar();
  syncMenu();
  $('loading').classList.add('hidden');
  frame();
}
boot();

// handle for debugging from the console
window.game = { visit: () => (VISIT ? { name: VISIT.name, plot: world.plot } : null), THREE, scene, camera, renderer, world, atmo, voxels, objects, traffic, peds, player, physics, settings, save, load, toggleVehicle, setMode, keys, action, hotbar: () => hotbar, setLocked: (v) => (locked = v) };
