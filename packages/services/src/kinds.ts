/**
 * What each service point is: its name, where it is mounted, its load and how it is drawn. Loads and
 * cable limits follow house-planner's rules (MIT, egmalt), set to 230 V and common Indian and IEC
 * practice: 6 A sockets on 2.5 mm², 16 A power points and ACs on their own 4 mm² circuits.
 */
import type { Circuit, ElectricKind, FixtureKind } from '@openarch3d/spec';

export interface KindInfo {
  label: string;
  /** Metres above the floor; `ceiling` is mounted in the ceiling. */
  height: number | 'ceiling';
  watts: number;
  onWall: boolean;
  symbol: string;
}

export const ELECTRIC: Record<ElectricKind, KindInfo> = {
  socket: { label: 'Socket', height: 0.3, watts: 300, onWall: true, symbol: 'S' },
  socket2: { label: 'Double socket', height: 0.3, watts: 500, onWall: true, symbol: 'S2' },
  socket_wet: { label: 'Splash-proof socket', height: 1.2, watts: 500, onWall: true, symbol: 'SW' },
  power: { label: '16 A power point', height: 1.1, watts: 2000, onWall: true, symbol: 'P' },
  switch: { label: 'Switch board', height: 1.2, watts: 0, onWall: true, symbol: 'SB' },
  switch2: { label: 'Two-way switch', height: 1.2, watts: 0, onWall: true, symbol: '2W' },
  light: { label: 'Ceiling light', height: 'ceiling', watts: 40, onWall: false, symbol: 'L' },
  light_wall: { label: 'Wall light', height: 2.0, watts: 20, onWall: true, symbol: 'WL' },
  fan: { label: 'Ceiling fan', height: 'ceiling', watts: 75, onWall: false, symbol: 'F' },
  ac: { label: 'AC point', height: 2.2, watts: 1800, onWall: true, symbol: 'AC' },
  geyser: { label: 'Geyser point', height: 1.9, watts: 2000, onWall: true, symbol: 'G' },
  data: { label: 'TV / data', height: 0.45, watts: 10, onWall: true, symbol: 'D' },
  outdoor: { label: 'Outdoor socket', height: 1.0, watts: 500, onWall: true, symbol: 'O' },
  junction: { label: 'Junction box', height: 'ceiling', watts: 0, onWall: false, symbol: 'J' },
};

export const FIXTURE: Record<FixtureKind, { label: string; hot: boolean; drain: 50 | 75 | 110; inlet: number; depth: number; symbol: string }> = {
  wc: { label: 'WC', hot: false, drain: 110, inlet: 0.25, depth: 0.35, symbol: 'WC' },
  basin: { label: 'Wash basin', hot: true, drain: 50, inlet: 0.55, depth: 0.25, symbol: 'B' },
  shower: { label: 'Shower', hot: true, drain: 75, inlet: 1.0, depth: 0.45, symbol: 'SH' },
  bath: { label: 'Bath', hot: true, drain: 50, inlet: 0.6, depth: 0.4, symbol: 'BT' },
  sink: { label: 'Kitchen sink', hot: true, drain: 50, inlet: 0.55, depth: 0.3, symbol: 'K' },
  washer: { label: 'Washing machine', hot: false, drain: 50, inlet: 0.9, depth: 0.3, symbol: 'WM' },
  dishwasher: { label: 'Dishwasher', hot: false, drain: 50, inlet: 0.3, depth: 0.3, symbol: 'DW' },
  tap: { label: 'Tap', hot: false, drain: 50, inlet: 0.6, depth: 0.08, symbol: 'T' },
};

export const PRESETS: Record<Circuit['kind'], Pick<Circuit, 'breaker' | 'cable'>> = {
  light: { breaker: { type: 'MCB', rating: 10 }, cable: '3x1.5' },
  socket: { breaker: { type: 'RCBO', rating: 16 }, cable: '3x2.5' },
  power: { breaker: { type: 'RCBO', rating: 20 }, cable: '3x4' },
  wet: { breaker: { type: 'RCBO', rating: 16 }, cable: '3x2.5' },
  ac: { breaker: { type: 'MCB', rating: 20 }, cable: '3x4' },
  outdoor: { breaker: { type: 'RCBO', rating: 16 }, cable: '3x2.5' },
};

/** The largest breaker each copper section can carry. */
export const MAX_BREAKER: Record<string, number> = { '1.5': 10, '2.5': 16, '4': 25, '6': 32, '10': 40, '16': 63 };

/** Circuit colours, in a fixed order; text never wears them. */
export const CIRCUIT_COLORS = ['#e0452b', '#2a7de1', '#2f9e5b', '#9b4dca', '#d98a1d', '#0f9aa8', '#c2408f', '#6b7a1f', '#7a5230', '#4a55c9'];
export const WATER_COLORS = { cold: '#2f6fd6', hot: '#d64545', drain: '#7a5a3a', vent: '#8a8f98' } as const;

export const parseCable = (cable: string) => {
  const m = /^(\d)x(\d+(?:\.\d+)?)$/.exec(cable);
  return m ? { cores: Number(m[1]), section: Number(m[2]) } : null;
};
