/**
 * F-188: scenes the assistant writes in three.js. This file has no three.js in it, so the server can
 * use it: the budgets a scene is held to, the checks its code must pass before it is ever run, the
 * instructions the model writes against, and how code is wrapped to run with its reach cut down.
 */

/** What a scene may cost: the quality budget, checked after every run. */
export const SCENE_BUDGET = {
  triangles: 1_500_000,
  meshes: 2500,
  lights: 16,
  /** Metres from the middle to the furthest edge. */
  reach: 5000,
  buildSeconds: 15,
  codeChars: 200_000,
} as const;

export interface SceneStats {
  triangles: number;
  meshes: number;
  lights: number;
  /** World box, metres, y up: min x, y, z, max x, y, z. */
  box: [number, number, number, number, number, number];
  animated: boolean;
}

/** Calls and names a scene's code may not use. The sandbox is the wall; this keeps honest code honest. */
const FORBIDDEN: [RegExp, string][] = [
  [/\bfetch\b|XMLHttpRequest|WebSocket|EventSource|navigator\s*\.\s*sendBeacon/, 'reaches the network'],
  [/\bimport\s*\(|\bimportScripts\b|\brequire\s*\(|^\s*import\s|^\s*export\s/m, 'loads other code'],
  [/\beval\b|\bFunction\b|\.constructor\b|__proto__|\bReflect\b|\bProxy\b/, 'builds code at run time'],
  [/\b(localStorage|sessionStorage|indexedDB|caches|cookie)\b/, 'reads or writes storage'],
  [/\b(window|globalThis|document|opener|postMessage)\b|\blocation\s*\.|\b(parent|top|self)\s*\./, 'reaches the page outside the scene'],
  [/\b(Worker|SharedWorker|setInterval|setTimeout|requestAnimationFrame)\b/, 'runs code on its own clock (use update(dt) instead)'],
  [/<\/script|<!--/i, 'contains page markup'],
];

/** What is wrong with a scene's code before it runs. Empty when it may run. @deterministic */
export function codeProblems(code: string): string[] {
  const problems: string[] = [];
  if (code.length > SCENE_BUDGET.codeChars) problems.push(`The code is ${code.length} characters; at most ${SCENE_BUDGET.codeChars}.`);
  if (!/\bfunction\s+build\s*\(/.test(code)) problems.push('The code must define `function build({ THREE, kit, seed })`.');
  // Comments and strings may mention anything; only code counts.
  const bare = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  for (const [pattern, why] of FORBIDDEN) {
    const found = bare.match(pattern);
    if (found) problems.push(`The code ${why}: \`${found[0].trim()}\` is not allowed.`);
  }
  return problems;
}

/** Names hidden from a scene's code: each is a parameter of its wrapper, so inside it they are undefined. */
const HIDDEN = ['window', 'self', 'globalThis', 'document', 'parent', 'top', 'opener', 'frames', 'location', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'navigator', 'Worker', 'SharedWorker', 'postMessage', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'Function'];

/**
 * The code as an inline script that sets `window.__sceneBuild` to its `build`, or to null. An inline
 * script runs under a page's content policy without `unsafe-eval`; the code inside cannot make more.
 */
export function wrapSceneCode(code: string): string {
  const safe = code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
  // The code sits in a block of its own, so it may still name its own things `top` or `location`.
  return `window.__sceneBuild = (function (${HIDDEN.join(', ')}) {\n"use strict";\n{\n${safe}\n;return typeof build === 'function' ? build : null;\n}\n})();`;
}

/** The code out of a model's answer: the first fenced block, or the whole answer. */
export function extractCode(answer: string): string {
  const fenced = answer.match(/```(?:js|javascript|ts|typescript)?\s*\n([\s\S]*?)```/);
  return (fenced ? fenced[1]! : answer).trim();
}

/** The instructions a model writes a scene against. */
export const SCENE_SYSTEM = `You write a whole 3D scene as JavaScript for three.js (r17x), to the standard of professional architectural visualisation: clean, real proportions, real materials, considered composition. No cartoon look.

Reply with ONE fenced \`\`\`js block and nothing else. It defines:

function build({ THREE, kit, seed }) {
  const scene = new THREE.Group();
  // ... build everything into scene ...
  return { scene, update(dt, t) { /* optional: move things; dt and t in seconds */ }, spawn: [x, z, yaw] };
}

Rules:
- Metres. y is up. The ground is y = 0. +z is south, +x is east. A person is 1.75 m tall; doors are 2.1 m; a storey is 3 to 3.3 m.
- Everything goes inside the group you return. No imports, no network, no window or document, no timers, no eval. Use kit.random() (seeded) instead of Math.random.
- Keep within budget: at most 1,500,000 triangles and 2,500 meshes. Repeat things with kit.instances. At most 16 lights; the viewer already gives sun, sky and soft shadows, so add lights only for lamps.
- spawn is where a visitor starts walking: [x, z, yawRadians], on open ground, looking at the main subject. yaw 0 looks toward -z (north).
- update(dt, t) is only for things that move (traffic, water, a turning sign, people walking). Leave it out for a still scene. Set obj.userData.solid = false on anything that moves, so a visitor is not stopped where it started; kit.person is already so.
- Every part must rest on the ground or on another part: the check refuses parts that float with nothing touching them. Mark a part that is meant to hang (a bird, a cloud) with userData.floats = true.
- Light it so the pictures read: nothing blown out to white over large areas, nothing lost in black.
- Use the kit. Its materials are tuned PBR with real textures, and its parts are well modelled, which makes the scene look right:
  kit.material(name) where name is one of: concrete, plaster, white-plaster, brick, stone, marble, tile, wood, dark-wood, glass, water, asphalt, paving, grass, soil, sand, metal, steel, brass, roof-tile, fabric, leather, leaves, bark, road-marking, or '#rrggbb'. kit.material(name, { color, roughness, metalness }) varies one.
  kit.box(width, height, depth, material, { at: [x, y, z], rotY }) — a box standing on y.
  kit.cylinder(radiusTop, radiusBottom, height, material, { at, segments })
  kit.sphere(radius, material, { at })
  kit.extrude(points /* [[x, z], ...] footprint */, height, material, { y }) — a prism standing on y.
  kit.walls(points, { height, thickness, material, closed, windows: { every, width, height, sill }, glass }) — walls with real window openings and glass.
  kit.building({ footprint: [[x, z], ...], floors, floorHeight, facade: 'glass' | 'plaster' | 'brick' | 'stone', roof: 'flat' | 'gable', balconies: boolean, shops: boolean /* shop windows along the ground floor */ })
  kit.mesh(geometry, material, { at, rotY }) — your own THREE geometry with a kit material.
  kit.road(points /* [[x, z], ...] centre line */, { width, lanes, footpath }) — asphalt, kerbs, footpaths and markings.
  kit.ground(width, depth, material) — the ground, centred on 0.
  kit.tree([x, z], { height, kind: 'round' | 'pine' | 'palm' }) and kit.trees(points, options) — many, instanced.
  kit.car([x, z], heading, { kind: 'car' | 'suv' | 'van' | 'bus', color }) — heading in radians, 0 toward +x.
  kit.person([x, z], heading, { shirt }) and kit.lamp([x, z], { height })
  kit.instances(geometry, material, transforms /* [{ at: [x, y, z], rotY, scale }] */)
  kit.random(), kit.noise(x, z) in -1..1, kit.canvasTexture(width, height, draw /* (ctx2d) => void */)
- Plain THREE geometry (LatheGeometry, TubeGeometry, ExtrudeGeometry, shapes and curves) is welcome for anything the kit lacks. Give meshes kit materials.
- Make it feel real and lived in: kerbs, paving joints, planting, street furniture, glazing with frames, roof parapets, people at a believable density. Vary heights and colours a little with kit.random().`;

/** How a model is asked to mend code that failed, or did not look as asked. */
export function repairPrompt(request: string, code: string, problems: string[]): string {
  return `The scene was asked for as: ${request}\n\nThe code below has these problems:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nReply with the whole corrected code in one \`\`\`js block.\n\n\`\`\`js\n${code}\n\`\`\``;
}

/** How a model is asked to judge pictures of a scene against what was asked. */
export const REVIEW_SYSTEM = `You judge pictures of a 3D scene against the request it was made for, as an architectural visualisation art director. Reply with JSON only: {"score": 1-10, "fixes": ["...", "..."]}. score 8 or more means it matches the request and looks professional. fixes are at most 5 concrete changes to the scene (what, where, how big), most important first; none if the score is 8 or more.`;
