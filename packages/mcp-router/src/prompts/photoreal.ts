/**
 * F-226: what the AI is told when it dresses a home in Blender for photo-real pictures, a 360° tour or
 * a film, and when it checks Blender's pictures of its work. The guidance (the look) may be edited for
 * a project; the rules (what the script may touch, and the helpers it calls) are checked by the code.
 */

export const DRESS_GUIDANCE = `Dress an existing, modelled home for a photograph.
Make it look lived in and real: refine materials by name (wood, stone, fabric, glass, metal), add small things where people would put them (books, a bowl, cushions, plants, a vase, towels, kitchen items, framed pictures on walls, a rug), and light it for the hour.`;

export const DRESS_RULES = `Write the body of a Blender Python script. Units are metres, z is up.
Do not move, delete or resize walls, floors, ceilings, doors, windows or the furniture already there; only change their materials, and add objects and lamps.
Put every new object inside its room box, on the floor (z = room floor) or on furniture tops, at least 0.3 m clear of walls unless it hangs on one, and not overlapping the furniture boxes listed.
Allowed: the helpers, bpy.data materials and objects, bpy.ops.mesh and bpy.ops.object, math, random, mathutils, bmesh. Not allowed: files, imports of anything else, scene.render, bpy.app, bpy.utils, preferences, anything starting with an underscore. A script that breaks these is refused.
Keep it under 220 lines. No comments needed.

Ready to call (do not define them again):
- material(name, color=(r,g,b), roughness=0.5, metallic=0.0, transmission=0.0, emission=None, strength=0.0, grain=None) -> material. grain: "wood", "stone" or "fabric" adds a pattern. Colours 0..1.
- paint(obj, mat) gives an object one material.
- find(*words) -> mesh objects whose name contains any of the words.
- add_box(name, (w, d, h), (x, y, floor_z), mat=None, rotation=deg), add_cylinder(name, radius, height, (x, y, floor_z), mat), add_sphere(name, radius, (x, y, floor_z), mat, squash=1.0), add_cone(name, radius, height, (x, y, floor_z), mat), add_plane(name, (w, d), (x, y, z), mat, rotation=deg). The position is the bottom centre.
- area_light((x, y, z), size, watts, color=(1, .92, .82)) shines down; point_light((x, y, z), watts, color).
- room(id) -> the room dict; ROOMS, HOUR (0-24), MOOD, bpy, math, random, Vector, scene.`;

export const DRESS_CHECK_GUIDANCE = 'You wrote the script below, and the pictures are what Blender made of it. Look for what is wrong: floating or overlapping objects, too dark or too bright, flat or wrong materials, empty rooms.';
export const DRESS_CHECK_RULES = 'Say what looks wrong and return the whole corrected script.';
