/**
 * F-201: the numbers the services and utilities are designed to, as data: one set for each region, every
 * value with the standard and edition it comes from and how well that is known. `official` means read in
 * the standard itself; `summary` means confirmed from published summaries of it; `practice` means common
 * design practice that a reviewer should confirm against the local code. The checks name the rule they
 * apply, so a drawing says why, and an engineer can see where each number came from.
 */
import type { CodeRegion, ServiceRules } from '@openarch3d/spec';

/** F-220: the rule sets by name, as the Standards list shows them. */
export const CODE_NAMES: Record<CodeRegion, string> = { IN: 'India (IS, NBC)', US: 'US (NEC, IPC)', EU: 'IEC and EN (Europe)' };

export interface Rule<T> {
  value: T;
  /** The standard, edition and clause where known: "CPHEEO Water Supply Manual 2024". */
  source: string;
  /** F-228: `ai` is a figure the AI gave for the project's country, with its source. */
  basis: 'official' | 'summary' | 'practice' | 'ai';
}

/** Peak factors by the population served: the first band whose `upTo` is at least the population. */
export type Bands = { upTo: number; factor: number }[];

export interface Standards {
  region: CodeRegion;
  name: string;
  electrical: {
    code: Rule<string>;
    /** Single-phase supply, volts. */
    voltage: Rule<number>;
    /** Most voltage drop from the board to the far end of a final circuit, percent. */
    maxDropPct: Rule<number>;
    /** Residual-current protection on wet-area circuits, mA. */
    wetRcdMa: Rule<number>;
    /** No ordinary socket or switch this close to a shower or bath, metres. */
    wetZoneM: Rule<number>;
    /** Most resistance of the earth electrode, ohms. */
    earthOhms: Rule<number>;
    earthing: Rule<string>;
    /** Most the supply voltage may fall at a consumer, percent. */
    supplyTolerancePct: Rule<number>;
  };
  plumbing: {
    code: Rule<string>;
    /** Litres a person a day in a home. */
    lpcd: Rule<number>;
    /** Overhead storage, as days of use. */
    overheadDays: Rule<number>;
    /** Underground sump, as days of use. */
    sumpDays: Rule<number>;
    /** Longest WC branch to the stack, metres. */
    wcMaxRunM: Rule<number>;
  };
  water: {
    code: Rule<string>;
    lpcd: Rule<number>;
    /** Peak-hour factor for a 24-hour supply, by population. */
    peak24x7: Rule<Bands>;
    /** Peak factor for a supply of some hours a day, by population. */
    peakIntermittent: Rule<Bands>;
    /** Design velocity in distribution mains, m/s. */
    velocity: Rule<number>;
    minDia: Rule<number>;
    /** Least residual pressure at a connection, metres of water. */
    minResidual: Rule<number>;
    /** Storage as a share of a day's demand. */
    storageShare: Rule<number>;
  };
  sewer: {
    code: Rule<string>;
    /** Share of water that comes back as sewage. */
    returnShare: Rule<number>;
    peak: Rule<Bands>;
    minDia: Rule<number>;
    /** Self-cleansing velocity at peak flow, m/s. */
    minVelocity: Rule<number>;
    /** Most depth of flow as a share of the bore at peak. */
    maxDepthRatio: Rule<number>;
    manholeSpacing: Rule<number>;
    /** Deeper than this, pump the sewage up. */
    maxDepth: Rule<number>;
    /** Least clear gap between a water main and a sewer, metres. */
    waterSeparation: Rule<number>;
  };
  storm: {
    code: Rule<string>;
    /** Design rainfall intensity when none is given, mm/h. */
    intensity: Rule<number>;
  };
  fire: {
    code: Rule<string>;
    hydrantSpacing: Rule<number>;
    /** Fire station within this road distance of every home, metres. */
    stationReach: Rule<number>;
    /** A detector in every room over this floor area, m2, and in every bedroom and corridor. */
    detectorArea: Rule<number>;
  };
  planning: {
    code: Rule<string>;
    reach: Rule<{ school: number; park: number; shops: number; health: number; bus: number }>;
    serves: Rule<{ school: number; health: number }>;
    /** Parks as a share of the land. */
    openShare: Rule<number>;
    parkPerPerson: Rule<number>;
  };
  hvac: {
    code: Rule<string>;
    /** Indoor design temperature for cooling, C. */
    indoorC: Rule<number>;
    /** Fresh air a person, litres a second. */
    freshAirLps: Rule<number>;
    /** Air changes an hour from a bathroom or kitchen exhaust. */
    exhaustAch: Rule<{ bathroom: number; kitchen: number }>;
  };
}

const r = <T>(value: T, source: string, basis: Rule<T>['basis']): Rule<T> => ({ value, source, basis });

export const STANDARDS: Record<CodeRegion, Standards> = {
  IN: {
    region: 'IN',
    name: 'India (BIS, CPHEEO, NBC 2016, URDPFI)',
    electrical: {
      code: r('IS 732:2019 and NBC 2016 Part 8 Section 2', 'IS 732:2019 (4th revision); NBC 2016 Part 8 Sec 2', 'summary'),
      voltage: r(230, 'IS 12360 / CEA regulations: 230 V single phase', 'practice'),
      maxDropPct: r(5, 'IS 732:2019, voltage drop limit for final circuits', 'practice'),
      wetRcdMa: r(30, 'IS 732:2019, additional protection by 30 mA RCD', 'practice'),
      wetZoneM: r(0.6, 'IS 732:2019 / IEC 60364-7-701 zone 2 (0.6 m)', 'practice'),
      earthOhms: r(5, 'IS 3043:2018, earth electrode resistance for buildings', 'practice'),
      earthing: r('IS 3043:2018', 'IS 3043:2018 (2nd revision), Code of practice for earthing', 'summary'),
      supplyTolerancePct: r(6, 'CEA Supply Code: low voltage within 6% of declared', 'practice'),
    },
    plumbing: {
      code: r('NBC 2016 Part 9', 'NBC 2016 Part 9 Plumbing Services, Sections 1 and 2', 'summary'),
      lpcd: r(135, 'NBC 2016 Part 9 / IS 1172: 135 lpcd with full flushing', 'summary'),
      overheadDays: r(0.5, 'NBC 2016 Part 9 Sec 1: overhead storage about half a day', 'practice'),
      sumpDays: r(1, 'NBC 2016 Part 9 Sec 1: underground storage about a day', 'practice'),
      wcMaxRunM: r(6, 'NBC 2016 Part 9 Sec 2: keep WC branches short (6 m)', 'practice'),
    },
    water: {
      code: r('CPHEEO Manual on Water Supply and Treatment Systems, 2024', 'MoHUA CPHEEO manual, March 2024 (Drink from Tap)', 'summary'),
      lpcd: r(135, 'CPHEEO 2024: 135 lpcd for cities with sewerage', 'summary'),
      peak24x7: r(
        [
          { upTo: 50_000, factor: 1.8 },
          { upTo: 200_000, factor: 1.5 },
          { upTo: Infinity, factor: 1.3 },
        ],
        'CPHEEO 2024: 1.3 to 1.8 for 24x7 supply',
        'summary',
      ),
      peakIntermittent: r(
        [
          { upTo: 50_000, factor: 3 },
          { upTo: 200_000, factor: 2.5 },
          { upTo: Infinity, factor: 2 },
        ],
        'CPHEEO: 2 to 3 for intermittent supply',
        'summary',
      ),
      velocity: r(1.2, 'CPHEEO: 1.0 to 1.8 m/s typical, 2.4 m/s at most', 'summary'),
      minDia: r(100, 'CPHEEO: least distribution main 100 mm', 'summary'),
      minResidual: r(7, 'CPHEEO: 7 m for one storey, 12 m for two, 17 m for three', 'summary'),
      storageShare: r(1 / 3, 'CPHEEO: service reservoir about a third of a day', 'practice'),
    },
    sewer: {
      code: r('CPHEEO Manual on Sewerage and Sewage Treatment Systems, 2013', 'MoUD CPHEEO sewerage manual, 2013', 'summary'),
      returnShare: r(0.8, 'CPHEEO 2013: 80% of water supplied', 'summary'),
      peak: r(
        [
          { upTo: 20_000, factor: 3 },
          { upTo: 50_000, factor: 2.5 },
          { upTo: 750_000, factor: 2.25 },
          { upTo: Infinity, factor: 2 },
        ],
        'CPHEEO 2013: 3.0 / 2.5 / 2.25 / 2.0 by contributory population',
        'summary',
      ),
      minDia: r(200, 'CPHEEO 2013: 150 mm least, 200 mm recommended in practice', 'summary'),
      minVelocity: r(0.6, 'CPHEEO 2013: 0.6 m/s at peak for separate sewers', 'summary'),
      maxDepthRatio: r(0.8, 'CPHEEO 2013: d/D at most 0.8 at peak', 'summary'),
      manholeSpacing: r(30, 'CPHEEO 2013: 30 m on sewers up to 0.9 m', 'practice'),
      maxDepth: r(5.5, 'CPHEEO practice: lift beyond 5 to 6 m deep', 'practice'),
      waterSeparation: r(3, 'CPHEEO: 3 m horizontally from water mains', 'practice'),
    },
    storm: {
      code: r('CPHEEO 2019 Manual on Storm Water Drainage Systems', 'MoHUA CPHEEO storm water manual, 2019', 'practice'),
      intensity: r(50, 'CPHEEO storm manual: 2-year return in most towns, about 40 to 60 mm/h', 'practice'),
    },
    fire: {
      code: r('NBC 2016 Part 4 and URDPFI', 'NBC 2016 Part 4 Fire and Life Safety; URDPFI 2015', 'summary'),
      hydrantSpacing: r(100, 'CPHEEO / state fire services: hydrants every 100 to 150 m', 'practice'),
      stationReach: r(3000, 'URDPFI 2015: fire station within 1 to 3 km', 'practice'),
      detectorArea: r(0, 'NBC 2016 Part 4 / IS 2189: detectors in every room and corridor', 'practice'),
    },
    planning: {
      code: r('URDPFI Guidelines 2015', 'MoUD URDPFI Guidelines Vol I, 2015', 'summary'),
      reach: r({ school: 800, park: 500, shops: 500, health: 1000, bus: 500 }, 'URDPFI 2015 walking distances', 'practice'),
      serves: r({ school: 5000, health: 15000 }, 'URDPFI 2015: a primary school for 5,000, a dispensary for 15,000', 'summary'),
      openShare: r(0.1, 'URDPFI 2015: 10 to 12% recreational land', 'practice'),
      parkPerPerson: r(10, 'URDPFI 2015: 10 to 12 m2 of open space a person', 'practice'),
    },
    hvac: {
      code: r('NBC 2016 Part 8 Section 3 and ECBC 2017', 'NBC 2016 Part 8 Sec 3; ECBC 2017', 'practice'),
      indoorC: r(24, 'NBC 2016 Part 8 Sec 3 / ECBC: 24 C for comfort cooling', 'practice'),
      freshAirLps: r(5, 'NBC 2016 Part 8 Sec 3: about 5 l/s a person in homes', 'practice'),
      exhaustAch: r({ bathroom: 8, kitchen: 10 }, 'NBC 2016 Part 8 Sec 1: toilets and kitchens', 'practice'),
    },
  },
  US: {
    region: 'US',
    name: 'United States (NEC, IPC, Ten States Standards)',
    electrical: {
      code: r('NFPA 70 (NEC)', 'NFPA 70 National Electrical Code', 'practice'),
      voltage: r(120, 'NEC: 120/240 V split phase', 'practice'),
      maxDropPct: r(5, 'NEC 210.19 informational note: 3% branch, 5% total', 'practice'),
      wetRcdMa: r(5, 'NEC 210.8: GFCI (about 5 mA) in bathrooms and kitchens', 'practice'),
      wetZoneM: r(0.9, 'NEC 406.9(C): no receptacle within 3 ft of a tub or shower', 'practice'),
      earthOhms: r(25, 'NEC 250.53: a single rod of 25 ohms or less', 'practice'),
      earthing: r('NEC Article 250', 'NFPA 70 Article 250 Grounding and Bonding', 'practice'),
      supplyTolerancePct: r(5, 'ANSI C84.1 Range A: within 5%', 'practice'),
    },
    plumbing: {
      code: r('International Plumbing Code', 'ICC International Plumbing Code', 'practice'),
      lpcd: r(300, 'US homes use about 80 gallons a person a day', 'practice'),
      overheadDays: r(0, 'US homes are fed from the main, with no roof tank', 'practice'),
      sumpDays: r(0, 'US homes have no sump', 'practice'),
      wcMaxRunM: r(1.8, 'IPC 906: trap-to-vent distance for a 3 in WC drain', 'practice'),
    },
    water: {
      code: r('AWWA M32 and Ten States Standards (water)', 'AWWA M32; Recommended Standards for Water Works', 'practice'),
      lpcd: r(380, 'US municipal use about 100 gallons a person a day', 'practice'),
      peak24x7: r(
        [
          { upTo: 50_000, factor: 3 },
          { upTo: 200_000, factor: 2.5 },
          { upTo: Infinity, factor: 2 },
        ],
        'AWWA M32: peak hour 2 to 3 times the average day',
        'practice',
      ),
      peakIntermittent: r([{ upTo: Infinity, factor: 3 }], 'US supply is continuous', 'practice'),
      velocity: r(1.5, 'AWWA: 5 ft/s design velocity', 'practice'),
      minDia: r(150, 'Ten States Standards: 6 in least main with hydrants', 'practice'),
      minResidual: r(14, 'Ten States Standards: 20 psi at all points', 'practice'),
      storageShare: r(1 / 4, 'AWWA: equalisation and fire storage', 'practice'),
    },
    sewer: {
      code: r('Ten States Standards (wastewater)', 'Recommended Standards for Wastewater Facilities', 'practice'),
      returnShare: r(0.8, 'Ten States: 80% return', 'practice'),
      peak: r(
        [
          { upTo: 10_000, factor: 4 },
          { upTo: 100_000, factor: 3 },
          { upTo: Infinity, factor: 2.5 },
        ],
        'Ten States Standards: peaking factors',
        'practice',
      ),
      minDia: r(200, 'Ten States Standards: 8 in least gravity sewer', 'practice'),
      minVelocity: r(0.6, 'Ten States Standards: 2 ft/s', 'practice'),
      maxDepthRatio: r(0.75, 'Ten States Standards: flowing three quarters full', 'practice'),
      manholeSpacing: r(120, 'Ten States Standards: at most 400 ft apart', 'practice'),
      maxDepth: r(6, 'US practice', 'practice'),
      waterSeparation: r(3, 'Ten States Standards: 10 ft horizontally from water mains', 'practice'),
    },
    storm: {
      code: r('Local drainage criteria (rational method)', 'Local storm drainage manual', 'practice'),
      intensity: r(75, 'A 10-year storm in much of the US', 'practice'),
    },
    fire: {
      code: r('NFPA 1 / NFPA 1710 / NFPA 72', 'NFPA 1 Fire Code; NFPA 1710; NFPA 72', 'practice'),
      hydrantSpacing: r(150, 'IFC Appendix C: about 500 ft apart', 'practice'),
      stationReach: r(2400, 'NFPA 1710: about 1.5 miles of road', 'practice'),
      detectorArea: r(0, 'NFPA 72: in every bedroom, outside each sleeping area and on every level', 'practice'),
    },
    planning: {
      code: r('Local zoning and service standards', 'Local planning standards', 'practice'),
      reach: r({ school: 1600, park: 800, shops: 800, health: 3000, bus: 400 }, 'Common US walkability targets', 'practice'),
      serves: r({ school: 7000, health: 20000 }, 'Common US service ratios', 'practice'),
      openShare: r(0.1, 'Common US park targets', 'practice'),
      parkPerPerson: r(25, 'NRPA median about 10 acres per 1,000 people', 'practice'),
    },
    hvac: {
      code: r('ASHRAE 55 / 62.2 / ACCA Manual J', 'ASHRAE 55; ASHRAE 62.2; ACCA Manual J', 'practice'),
      indoorC: r(24, 'ACCA Manual J: 75 F for cooling', 'practice'),
      freshAirLps: r(4, 'ASHRAE 62.2: about 7.5 cfm a person', 'practice'),
      exhaustAch: r({ bathroom: 8, kitchen: 10 }, 'ASHRAE 62.2: 50 cfm bath, 100 cfm kitchen', 'practice'),
    },
  },
  EU: {
    region: 'EU',
    name: 'Europe (HD 60364, EN 806, EN 752, EN 12056)',
    electrical: {
      code: r('IEC 60364 / HD 60364', 'IEC 60364 series (part 1, 2025)', 'summary'),
      voltage: r(230, 'EN 50160: 230 V', 'practice'),
      maxDropPct: r(4, 'IEC 60364-5-52 Annex G: 3% lighting, 5% other', 'practice'),
      wetRcdMa: r(30, 'IEC 60364-4-41 / 7-701: 30 mA RCD', 'practice'),
      wetZoneM: r(0.6, 'IEC 60364-7-701: zone 2 is 0.6 m', 'practice'),
      earthOhms: r(10, 'Common practice for TT systems with 30 mA RCDs', 'practice'),
      earthing: r('IEC 60364-5-54', 'IEC 60364-5-54 Earthing arrangements', 'practice'),
      supplyTolerancePct: r(10, 'EN 50160: within 10% of 230 V', 'practice'),
    },
    plumbing: {
      code: r('EN 806 and EN 12056', 'EN 806 water inside buildings; EN 12056 gravity drainage', 'practice'),
      lpcd: r(150, 'European homes use about 120 to 150 litres a person a day', 'practice'),
      overheadDays: r(0, 'Mains-fed, no roof tank', 'practice'),
      sumpDays: r(0, 'No sump', 'practice'),
      wcMaxRunM: r(4, 'EN 12056-2: unvented WC branch about 4 m', 'practice'),
    },
    water: {
      code: r('EN 805', 'EN 805 Water supply systems outside buildings', 'practice'),
      lpcd: r(150, 'European domestic use', 'practice'),
      peak24x7: r(
        [
          { upTo: 50_000, factor: 2.5 },
          { upTo: Infinity, factor: 2 },
        ],
        'EN 805 / national guidance',
        'practice',
      ),
      peakIntermittent: r([{ upTo: Infinity, factor: 2.5 }], 'European supply is continuous', 'practice'),
      velocity: r(1.2, 'EN 805 practice: 0.5 to 2 m/s', 'practice'),
      minDia: r(100, 'EN 805 practice: DN 100 with hydrants', 'practice'),
      minResidual: r(20, 'EN 805: about 2 bar at the connection', 'practice'),
      storageShare: r(1 / 3, 'Common European practice', 'practice'),
    },
    sewer: {
      code: r('EN 752', 'EN 752 Drain and sewer systems outside buildings', 'practice'),
      returnShare: r(0.9, 'European practice', 'practice'),
      peak: r(
        [
          { upTo: 10_000, factor: 3 },
          { upTo: Infinity, factor: 2 },
        ],
        'EN 752 / national guidance',
        'practice',
      ),
      minDia: r(200, 'EN 752 practice: DN 200 for public sewers', 'practice'),
      minVelocity: r(0.7, 'EN 752 practice: 0.7 m/s self-cleansing', 'practice'),
      maxDepthRatio: r(0.7, 'European practice', 'practice'),
      manholeSpacing: r(80, 'European practice: 50 to 100 m', 'practice'),
      maxDepth: r(6, 'European practice', 'practice'),
      waterSeparation: r(1, 'EN 805 practice', 'practice'),
    },
    storm: {
      code: r('EN 752', 'EN 752', 'practice'),
      intensity: r(60, 'A 2-year storm in much of Europe', 'practice'),
    },
    fire: {
      code: r('National fire codes (EN 54 for detection)', 'EN 54 fire detection', 'practice'),
      hydrantSpacing: r(150, 'European practice: 80 to 150 m', 'practice'),
      stationReach: r(5000, 'European practice', 'practice'),
      detectorArea: r(0, 'National rules: in every bedroom and escape route', 'practice'),
    },
    planning: {
      code: r('National planning standards', 'National planning standards', 'practice'),
      reach: r({ school: 1000, park: 300, shops: 500, health: 1000, bus: 400 }, 'WHO / common European targets', 'practice'),
      serves: r({ school: 5000, health: 10000 }, 'Common European ratios', 'practice'),
      openShare: r(0.1, 'Common European targets', 'practice'),
      parkPerPerson: r(9, 'WHO: at least 9 m2 of green space a person', 'practice'),
    },
    hvac: {
      code: r('EN 16798 / EN 12831', 'EN 16798-1 indoor environment; EN 12831 heat load', 'practice'),
      indoorC: r(25, 'EN 16798-1 category II cooling', 'practice'),
      freshAirLps: r(7, 'EN 16798-1: about 7 l/s a person', 'practice'),
      exhaustAch: r({ bathroom: 6, kitchen: 8 }, 'European practice', 'practice'),
    },
  },
};

export const standardsFor = (region?: CodeRegion | null): Standards => STANDARDS[region ?? 'IN'];

/** The factor for a population from a table of bands. */
export const bandFactor = (bands: Bands, population: number) => (bands.find((b) => population <= b.upTo) ?? bands.at(-1)!).factor;

/** A short citation for a rule, as a check shows it. */
export const cite = (rule: Rule<unknown>) =>
  `${rule.source}${rule.basis === 'official' ? '' : rule.basis === 'summary' ? ' (from summaries)' : rule.basis === 'ai' ? ' (given by the AI; confirm locally)' : ' (common practice; confirm locally)'}`;

/** F-228: the region's standards with the country's own voltage-drop limit, when the AI gave one. */
export function standardsWith(region: CodeRegion | null | undefined, rules: ServiceRules | undefined): Standards {
  const std = standardsFor(region);
  if (rules?.maxDropPct === undefined) return std;
  return { ...std, electrical: { ...std.electrical, maxDropPct: { value: rules.maxDropPct, source: rules.source, basis: 'ai' } } };
}
