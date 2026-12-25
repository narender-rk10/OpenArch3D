/** Every number a rule compares against. Profiles override these and never touch rule code. */
export interface RuleParams {
  minRoomAreaPerType: Record<string, number>;
  minRoomWidth: number;
  minCorridorWidth: number;
  minCeilingHeight: number;
  minDoorWidth: number;
  minAccessibleDoorWidth: number;
  minCirculationClearance: number;
  minEgressWidth: number;
  maxTravelDistance: number;
  minAdjacencyLength: number;
  adaDoorWidth: number;
  adaTurnDiameter: number;
  adaCorridorWidth: number;
  adaThreshold: number;
}

export const BASE_PARAMS: RuleParams = {
  minRoomAreaPerType: { bedroom: 6.5, living: 10, kitchen: 4.5 },
  minRoomWidth: 2.1,
  minCorridorWidth: 0.9,
  minCeilingHeight: 2.4,
  minDoorWidth: 0.8,
  minAccessibleDoorWidth: 0.85,
  minCirculationClearance: 0.6,
  minEgressWidth: 0.9,
  maxTravelDistance: 20,
  minAdjacencyLength: 0.5,
  adaDoorWidth: 0.815,
  adaTurnDiameter: 1.525,
  adaCorridorWidth: 1.22,
  adaThreshold: 0.013,
};

export const HABITABLE_TYPES = new Set(['living', 'dining', 'kitchen', 'bedroom', 'study', 'office', 'meeting', 'reception']);

/** Spaces where a 2.1 m width is not expected. They have their own width rules or none. */
export const WIDTH_EXEMPT_TYPES = new Set(['corridor', 'entry', 'stair', 'storage', 'utility', 'lobby', 'lift', 'shaft']);
