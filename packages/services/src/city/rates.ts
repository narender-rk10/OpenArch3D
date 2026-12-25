/**
 * F-200: what each kind of plot needs, and the sizes and rates the city's networks are built of. Indian
 * defaults: water and sewerage after the CPHEEO manuals, planning reach after URDPFI, costs as rough 2026
 * rates in rupees. They make an indicative design, for a utilities engineer to check.
 */
import type { FacilityKind, UtilityNetwork, Zone } from '@openarch3d/spec';

export interface ZoneRate {
  /** People in each 100 m2 of floor: residents for homes, staff and visitors otherwise. */
  people: number;
  /** Litres a person a day. */
  lpcd: number;
  /** Electrical load, volt-amperes a m2 of floor (or of plot for parks and parking). */
  va: number;
  /** Share of rain that runs off. */
  runoff: number;
  /** Whether its people live there. */
  residents: boolean;
}

export const ZONE_RATES: Record<Zone, ZoneRate> = {
  residential: { people: 4, lpcd: 135, va: 25, runoff: 0.55, residents: true },
  mixed: { people: 4, lpcd: 110, va: 45, runoff: 0.7, residents: true },
  commercial: { people: 6, lpcd: 45, va: 70, runoff: 0.8, residents: false },
  office: { people: 8, lpcd: 45, va: 80, runoff: 0.75, residents: false },
  school: { people: 10, lpcd: 45, va: 20, runoff: 0.5, residents: false },
  civic: { people: 4, lpcd: 45, va: 35, runoff: 0.6, residents: false },
  industrial: { people: 2, lpcd: 45, va: 100, runoff: 0.75, residents: false },
  park: { people: 0, lpcd: 0, va: 1, runoff: 0.15, residents: false },
  parking: { people: 0, lpcd: 0, va: 5, runoff: 0.85, residents: false },
};

/** Litres a m2 of park a day for watering, best met from the treatment plant's water. */
export const IRRIGATION = 3;
export const PERSONS_PER_HOME = 4.5;


export const WATER_DIA = [100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600];
export const SERVICE_DIA = [20, 25, 32, 40, 50, 63, 75, 90, 110, 160, 200];
export const SEWER_DIA = [200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600, 1800];
export const STORM_DIA = [300, 450, 600, 750, 900, 1000, 1200, 1400, 1600, 1800];
export const TRANSFORMER_KVA = [100, 160, 250, 400, 630, 1000];
/** 11 kV XLPE aluminium cables, by the kVA they carry. */
export const HT_CABLE: [number, string][] = [
  [3500, '3C 95'],
  [4500, '3C 150'],
  [6000, '3C 240'],
  [6800, '3C 300'],
];
/** 1.1 kV XLPE aluminium cables, by the kVA they carry. */
export const LT_CABLE: [number, string][] = [
  [110, '3.5C 95'],
  [165, '3.5C 185'],
  [215, '3.5C 300'],
];
/** Gas: MDPE pipe by the homes beyond it. */
export const GAS_PIPE: [number, number][] = [
  [50, 32],
  [300, 63],
  [800, 90],
  [2000, 125],
  [5000, 180],
  [Infinity, 250],
];

/** Streetlights: spacing in metres, rows, and LED watts, by road kind. */
export const STREETLIGHT: Record<'highway' | 'avenue' | 'street' | 'lane', { spacing: number; rows: 1 | 2; watts: number }> = {
  highway: { spacing: 40, rows: 2, watts: 200 },
  avenue: { spacing: 30, rows: 2, watts: 150 },
  street: { spacing: 30, rows: 1, watts: 90 },
  lane: { spacing: 25, rows: 1, watts: 45 },
};


export const NETWORK_COLORS: Record<UtilityNetwork | 'fire', string> = {
  water: '#1e88e5',
  sewer: '#8d6e63',
  storm: '#00897b',
  power: '#e53935',
  streetlight: '#f9a825',
  gas: '#8e24aa',
  telecom: '#3949ab',
  waste: '#558b2f',
  fire: '#d32f2f',
};
export const LT_COLOR = '#fb8c00';
export const RAW_COLOR = '#64b5f6';

export const NETWORK_LABELS: Record<UtilityNetwork, string> = {
  water: 'Water supply',
  sewer: 'Sewerage',
  storm: 'Storm drains',
  power: 'Power',
  streetlight: 'Streetlights',
  gas: 'Piped gas',
  telecom: 'Telecom',
  waste: 'Solid waste',
};

export const FACILITY_INFO: Record<FacilityKind, { label: string; network: UtilityNetwork | 'fire' | 'transit'; symbol: string }> = {
  reservoir: { label: 'Elevated reservoir', network: 'water', symbol: 'ESR' },
  treatment: { label: 'Water treatment plant', network: 'water', symbol: 'WTP' },
  stp: { label: 'Sewage treatment plant', network: 'sewer', symbol: 'STP' },
  outfall: { label: 'Storm outfall', network: 'storm', symbol: 'OUT' },
  substation: { label: '33/11 kV substation', network: 'power', symbol: 'SS' },
  gas_station: { label: 'City gas station', network: 'gas', symbol: 'CGS' },
  exchange: { label: 'Telecom exchange', network: 'telecom', symbol: 'TEL' },
  transfer: { label: 'Waste transfer station', network: 'waste', symbol: 'WTS' },
  fire_station: { label: 'Fire station', network: 'fire', symbol: 'FIRE' },
  bus_depot: { label: 'Bus depot', network: 'transit', symbol: 'BUS' },
};

/** Which plant each network starts from, or ends at, and the others it can fall back on. */
export const ROOT_OF: Record<UtilityNetwork, FacilityKind[]> = {
  water: ['reservoir', 'treatment'],
  sewer: ['stp', 'outfall'],
  storm: ['outfall', 'stp'],
  power: ['substation'],
  streetlight: ['substation'],
  gas: ['gas_station'],
  telecom: ['exchange'],
  waste: ['transfer'],
};

/** Rough 2026 rates in rupees, laid and jointed, with trenching and reinstatement. */
export const RATE = {
  waterPerMm: 12,
  waterBase: 800,
  servicePerMm: 8,
  serviceBase: 300,
  sewerPerMm: 15,
  sewerBase: 2000,
  sewerPerDeepMetre: 1500,
  manhole: 60_000,
  stormPerMm: 10,
  stormBase: 1500,
  boxPerM2: 45_000,
  ht: 2500,
  lt: 1500,
  transformerPerKva: 1200,
  transformerCivil: 300_000,
  substationPerMva: 8_000_000,
  streetlight: 45_000,
  feederPillar: 120_000,
  hydrant: 40_000,
  reservoirPerKl: 18_000,
  wtpPerMld: 10_000_000,
  stpPerMld: 15_000_000,
  liftStation: 2_500_000,
  gasPerM: 1500,
  drs: 1_500_000,
  ductPerM: 600,
  handhole: 25_000,
  tower: 3_500_000,
  bin: 35_000,
  truck: 3_000_000,
  transferPerTonne: 300_000,
  rechargePit: 60_000,
} as const;

/** Typical aluminium XLPE cable data: ohm/km, nF/km and kA. Replace with the supplier's for a real check. */
export const CABLES: Record<string, { r: number; x: number; c: number; i: number }> = {
  '3C 95': { r: 0.411, x: 0.112, c: 280, i: 0.205 },
  '3C 150': { r: 0.265, x: 0.105, c: 330, i: 0.265 },
  '3C 240': { r: 0.161, x: 0.097, c: 400, i: 0.345 },
  '3C 300': { r: 0.13, x: 0.094, c: 430, i: 0.39 },
  '3.5C 95': { r: 0.41, x: 0.08, c: 0, i: 0.17 },
  '3.5C 185': { r: 0.21, x: 0.078, c: 0, i: 0.25 },
  '3.5C 300': { r: 0.13, x: 0.076, c: 0, i: 0.33 },
};

