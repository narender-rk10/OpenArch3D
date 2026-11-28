/**
 * F-199: electrical wiring and plumbing, as a part of any project. Routing and the electrical rules are
 * adapted from house-planner (MIT, Copyright (c) 2026 egmalt); see LICENSE-house-planner.txt.
 */
export { routeTree, pathLength, type Branch, type Terminal, type WallLine } from './route.js';
export { placeInRoom, doorsOf, snapToWall, roomAt, wallLines, SIDES, type Side } from './place.js';
export { ELECTRIC, FIXTURE, PRESETS, CIRCUIT_COLORS, WATER_COLORS, parseCable, type KindInfo } from './kinds.js';
export { ServicesAnswerSchema, rulesAnswer, fromAnswer, assignCircuits, roomsForModel, realLayouts, SERVICES_SYSTEM, servicesUser, type ServicesAnswer, type ServicesSystem } from './design.js';
export { computeServices, wetZoneWarnings, type ServicesCalc, type Run, type Mark, type Item, type Warning, type CircuitCalc, type RunSystem, type P3 } from './calc.js';
export { servicesSvg, type DrawSystem } from './svg.js';
export { applyServiceEdits, ServiceEditSchema, type ServiceEdit } from './edit.js';
