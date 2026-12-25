/**
 * F-263: in a real walkthrough, how much of each room can be walked to with W, doors and furniture and all.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/walk-free.ts
 */
import { readFileSync } from 'node:fs';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, type Point } from '@openarch3d/spec';
import { clearSpot, doorAgainst, DoorSet, furnitureInTheWay, movePlayer, roomAt, walkArea } from '../../packages/tour/src/core.js';
import { buildTourData } from '../../packages/tour/src/data.js';

for (const file of process.argv.slice(2)) {
  const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(file, 'utf8'))));
  const data = buildTourData(spec, buildBuilding(spec, compilePlan(spec)));
  const t = performance.now();
  const past = furnitureInTheWay(data);
  const ms = Math.round(performance.now() - t);
  const level = data.levels[0]!;
  const doors = new DoorSet(data.colliders.doors);
  const start = roomAt(level, [data.start.x, data.start.y]);
  const seen = new Set<string>();
  // Straight walks every way from every spot reached, a metre at a time, as someone exploring does.
  const queue: Point[] = [start ? clearSpot([data.start.x, data.start.y], walkArea(data, level, doors, past).boxes, start.polygon) : [data.start.x, data.start.y]];
  const rooms = new Set<string>();
  const key = (p: Point) => `${Math.round(p[0] * 4)},${Math.round(p[1] * 4)}`;
  while (queue.length > 0) {
    const from = queue.pop()!;
    const room = roomAt(level, from);
    if (room) rooms.add(room.roomId);
    for (let k = 0; k < 16; k++) {
      const dir: Point = [Math.cos((k * Math.PI) / 8) * 0.03, Math.sin((k * Math.PI) / 8) * 0.03];
      let at = from;
      for (let i = 0; i < 20; i++) {
        const against = doorAgainst(at, dir, doors, level);
        if (against) doors.set(against, true);
        const area = walkArea(data, level, doors, past);
        at = movePlayer(at, dir, area.boxes, area.bounds);
      }
      if (!seen.has(key(at))) {
        seen.add(key(at));
        queue.push(at);
      }
    }
  }
  console.log(`${file}: ${rooms.size} of ${level.rooms.length} rooms reached, ${past.size} pieces walked past, ${ms} ms${rooms.size < level.rooms.length ? `; not: ${level.rooms.filter((r) => !rooms.has(r.roomId)).map((r) => r.label).join(', ')}` : ''}`);
}
