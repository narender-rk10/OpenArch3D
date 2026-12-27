/**
 * F-279: what the walkthrough's own recorder is asked to film, and how its camera moves. Points are metres east,
 * north and up in the plan, as everywhere in a tour.
 */
export type P3 = [number, number, number];
export const MOVES = ['push-in', 'pull-back', 'slide', 'pan', 'rise', 'orbit'] as const;
export type Move = (typeof MOVES)[number];

/** One shot: across a room, from the clearest place to stand in it, or between two points outside. */
export interface FilmShot {
  roomId?: string;
  from?: { eye: P3; target: P3 };
  move: Move;
  seconds: number;
  caption: string;
}

export interface FilmScript {
  title: string;
  subtitle: string;
  closing: string;
  /** Always on screen: the pictures are of a proposal, not of a finished home. */
  notice: string;
  titleSeconds: number;
  closingSeconds: number;
  shots: FilmShot[];
}

export interface FilmMade {
  seconds: number;
  /** False when music was given but this browser could not add it. */
  sound: boolean;
}

const mix = (a: P3, b: P3, t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const turned = (p: P3, about: P3, angle: number): P3 => {
  const [dx, dy] = [p[0] - about[0], p[1] - about[1]];
  return [about[0] + dx * Math.cos(angle) - dy * Math.sin(angle), about[1] + dx * Math.sin(angle) + dy * Math.cos(angle), p[2]];
};

/** Where the camera is and what it looks at, `t` (0 to 1) of the way through a move that starts and ends gently. @deterministic */
export function cameraAt(eye: P3, target: P3, move: Move, outside: boolean, t: number): { eye: P3; target: P3 } {
  const x = Math.max(0, Math.min(1, t));
  const s = x * x * (3 - 2 * x);
  const reach = Math.hypot(target[0] - eye[0], target[1] - eye[1]) || 1;
  // Indoors a move stays small, to keep clear of the furniture and the walls.
  const near = mix(eye, [target[0], target[1], eye[2]], outside ? 0.28 : Math.min(0.3, 0.7 / reach));
  if (move === 'push-in') return { eye: mix(eye, near, s), target };
  if (move === 'pull-back') return { eye: mix(near, eye, s), target };
  if (move === 'rise') return { eye: [eye[0], eye[1], outside ? eye[2] + reach * 0.45 * s : eye[2] - 0.35 + 0.55 * s], target };
  if (move === 'orbit' && outside) return { eye: turned(eye, target, 0.7 * (s - 0.5)), target };
  // A slide looks the same way while it moves; a pan, and an orbit in a room, turn on the spot.
  if (move === 'slide') {
    const side = (outside ? reach * 0.2 : Math.min(0.5, reach * 0.12)) * (s - 0.5);
    const [nx, ny] = [-(target[1] - eye[1]) / reach, (target[0] - eye[0]) / reach];
    const from = mix(eye, near, 0.5);
    return { eye: [from[0] + nx * side, from[1] + ny * side, from[2]], target: [target[0] + nx * side, target[1] + ny * side, target[2]] };
  }
  return { eye, target: turned(target, eye, (outside ? 0.35 : 0.5) * (s - 0.5)) };
}
