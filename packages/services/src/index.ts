/**
 * F-199: electrical wiring and plumbing, as a part of any project. Routing and the electrical rules are
 * adapted from house-planner (MIT, Copyright (c) 2026 egmalt); see LICENSE-house-planner.txt.
 */
export { routeTree, pathLength, type Branch, type Terminal, type WallLine } from './route.js';
export { placeInRoom, doorsOf, snapToWall, roomAt, wallLines, wallPlacer, SIDES, type Side } from './place.js';
export { ELECTRIC, FIXTURE, PRESETS, CIRCUIT_COLORS, WATER_COLORS, parseCable, type KindInfo } from './kinds.js';
export { ServicesAnswerSchema, rulesAnswer, fromAnswer, assignCircuits, roomsForModel, realLayouts, servicesUser, type ServicesAnswer, type ServicesSystem } from './design.js';
export { computeServices, isElectric, wetZoneWarnings, type ServicesCalc, type Run, type Mark, type Item, type Warning, type CircuitCalc, type RunSystem, type P3, type FixtureDrain } from './calc.js';
export { servicesSvg, type DrawSystem } from './svg.js';
export { roomLabelSpot } from './label.js';
export { applyServiceEdits, ServiceEditSchema, type ServiceEdit } from './edit.js';
export { addStacks, stackSpots, STACK_REACH } from './stacks.js';
export { completeServices, cooledRooms } from './ac.js';
export { moveLeg, runSize, tryMove } from './moves.js';
// F-200: a city's utilities, laid under its roads.
export { roadGraph, shortest, supplyTree, projectOn, type Graph, type RoadGraph, type Edge, type TreeEdge } from './city/graph.js';
export { computeUtilities, groundFunction, localMoney, parcelNeeds, rupees, type LocalRate, withMapBuildings, type NetModel, type NetNode, type NetLink, type PowerModel, type UtilitiesCalc, type CityRun, type CityMark, type CityItem, type CityWarning, type ParcelNeed, type Reach, type RunRole } from './city/calc.js';
export { UtilitiesAnswerSchema, fallPlane, utilitiesRules, utilitiesFromAnswer, utilitiesUser, DEFAULT_NETWORKS, spotOnParcel, spotOnRoad, type UtilitiesAnswer } from './city/design.js';
export { applyUtilityEdits, UtilityEditSchema, type UtilityEdit } from './city/edit.js';
export { utilitiesSvg, mapFrame, type UtilitiesSvgOptions } from './city/svg.js';
export { NETWORK_COLORS, NETWORK_LABELS, FACILITY_INFO, ZONE_RATES, LT_COLOR, RAW_COLOR } from './city/rates.js';
export { STANDARDS, CODE_NAMES, standardsFor, standardsWith, bandFactor, cite, type Standards, type Rule, type Bands } from './standards.js';
export { toEpanet, toSwmm, toPandapower } from './city/export.js';
export { servicesSheets, servicesDxf, servicesIfcRuns, servicesTables, servicesIsometrics, type ServicesSheetData, type ServicesTables, type IsometricSheet } from './sheets.js';
export { computeExtras, EXTRA_COLORS, type ExtrasCalc, type ExtrasTotals } from './extras.js';
// F-207: the engineering behind the services.
export { gasPipe, GAS_LOAD, engineer, ENGINEERING, rulesWith, peakFlow, supplyPipe, ductSize, ductFriction, hazenWilliams, elbowsOf, teesOf, SUPPLY_PIPES, type Engineering, type EngineeringRules, type ScheduleRow, type OneLineNode } from './engineering.js';
export { SERVICES_SYSTEM, SERVICES_GUIDANCE, SERVICES_RULES, UTILITIES_SYSTEM, UTILITIES_GUIDANCE, UTILITIES_RULES } from './prompts.js';
