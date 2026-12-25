/**
 * F-224: the program Blender runs for photo-real pictures and films. Ours, fixed: it loads the model the
 * plan engine made, sets the sky, sun, renderer and cameras, and writes the pictures. In between it runs a
 * "dressing" script, the materials, objects and lamps that make the rooms look lived in, which the AI
 * writes. That script is read first and refused if it imports anything but geometry and maths, names a
 * built-in that reaches files or code, or touches Blender's files, preferences, add-ons, operators for
 * files, or anything starting with "_". It then runs with only safe built-ins. This lowers the risk; it is
 * not a full sandbox, so the runner also gives it a throwaway folder and a time limit.
 *
 * Every setting comes from one JSON file, so nothing the AI or the person wrote is pasted into this code.
 */
export const PHOTOREAL_SCRIPT = String.raw`import bpy, json, math, sys, ast, os, random, traceback
import builtins as _builtins
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
S = json.load(open(args[0], encoding="utf-8"))
OUT = S["outputDir"]
report = {"dressing": {}, "shots": [], "done": 0}


def save_report():
    with open(os.path.join(OUT, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f)


bpy.ops.wm.read_factory_settings(use_empty=True)
if S["sourceKind"] == "blend":
    bpy.ops.wm.open_mainfile(filepath=S["source"])
else:
    bpy.ops.import_scene.gltf(filepath=S["source"])
scene = bpy.context.scene

# What is in the model, for the AI to dress it by name.
inventory = []
for o in scene.objects:
    if o.type != "MESH":
        continue
    corners = [o.matrix_world @ Vector(c) for c in o.bound_box]
    lo = [min(c[i] for c in corners) for i in range(3)]
    hi = [max(c[i] for c in corners) for i in range(3)]
    inventory.append({
        "name": o.name,
        "size": [round(hi[i] - lo[i], 2) for i in range(3)],
        # The middle of its footprint, at its base.
        "at": [round((lo[0] + hi[0]) / 2, 2), round((lo[1] + hi[1]) / 2, 2), round(lo[2], 2)],
        "materials": [s.material.name for s in o.material_slots if s.material][:4],
    })
report["objectCount"] = len(inventory)

# Ground under the building, out to the horizon, so it never stands in a void.
lowest = min([min((o.matrix_world @ Vector(c)).z for c in o.bound_box) for o in scene.objects if o.type == "MESH"] or [0.0])
bpy.ops.mesh.primitive_plane_add(size=600.0, location=(0.0, 0.0, lowest - 0.002))
ground = bpy.context.active_object
ground.name = "ground_plane"
ground_mat = bpy.data.materials.new("ground-grass")
ground_mat.use_nodes = True
gp = ground_mat.node_tree.nodes.get("Principled BSDF")
gp.inputs["Base Color"].default_value = (0.16, 0.22, 0.09, 1.0)
gp.inputs["Roughness"].default_value = 1.0
ground.data.materials.append(ground_mat)
report["inventory"] = inventory[:300]


# ---------- renderer ----------
def use_gpu():
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
    except Exception:
        return "CPU"
    kinds = ["CUDA", "OPTIX", "HIP", "ONEAPI", "METAL"]
    for kind in kinds:
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            found = [d for d in prefs.devices if d.type == kind]
        except Exception:
            continue
        if found:
            for d in prefs.devices:
                d.use = d.type == kind
            return kind + ": " + ", ".join(d.name for d in found)
    return "CPU"


def setup_render(engine, samples, width, height):
    r = scene.render
    r.resolution_x = width
    r.resolution_y = height
    r.resolution_percentage = 100
    if engine == "cycles":
        r.engine = "CYCLES"
        device = use_gpu() if S.get("gpu", True) else "CPU"
        report["device"] = device
        scene.cycles.device = "CPU" if device == "CPU" else "GPU"
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        for name, value in (("use_adaptive_sampling", True), ("max_bounces", 8), ("caustics_reflective", False), ("caustics_refractive", False), ("blur_glossy", 1.0)):
            try:
                setattr(scene.cycles, name, value)
            except Exception:
                pass
    else:
        for name in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
            try:
                r.engine = name
                break
            except Exception:
                pass
        report["device"] = "EEVEE"
        # Light thrown back by walls and floors, worked out on screen each frame (no bake to go stale).
        for name, value in (("taa_render_samples", samples), ("use_raytracing", True), ("use_gtao", True), ("use_shadows", True),
                            ("use_fast_gi", True), ("fast_gi_method", "GLOBAL_ILLUMINATION"), ("fast_gi_distance", 3.0), ("fast_gi_quality", 0.5)):
            try:
                setattr(scene.eevee, name, value)
            except Exception:
                pass
    for transform in ("AgX", "Filmic"):
        try:
            scene.view_settings.view_transform = transform
            break
        except Exception:
            pass
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass


# ---------- sky and sun, from the hour and the cloud ----------
def setup_sky(hour, cloud, strength):
    world = bpy.data.worlds.new("Sky")
    world.use_nodes = True
    nodes = world.node_tree.nodes
    background = nodes["Background"]
    sky = nodes.new("ShaderNodeTexSky")
    for kind in ("MULTIPLE_SCATTERING", "NISHITA", "SINGLE_SCATTERING", "HOSEK_WILKIE", "PREETHAM"):
        try:
            sky.sky_type = kind
            break
        except Exception:
            pass
    day = math.sin(math.pi * (hour - 6.0) / 12.0) if 6.0 <= hour <= 18.0 else 0.0
    elevation = max(2.0, 68.0 * day)
    azimuth = math.radians(180.0 + (hour - 12.0) * 15.0)
    for name, value in (("sun_disc", False), ("sun_elevation", math.radians(elevation)), ("sun_rotation", azimuth), ("dust_density", 1.0 + 4.0 * cloud), ("air_density", 1.0)):
        try:
            setattr(sky, name, value)
        except Exception:
            pass
    # The sky lights the scene, but a little of it, mixed toward white, so the light is not blue.
    mix = nodes.new("ShaderNodeMixRGB")
    mix.inputs["Fac"].default_value = 0.35 + 0.4 * cloud
    mix.inputs["Color2"].default_value = (0.9, 0.92, 0.95, 1.0)
    world.node_tree.links.new(sky.outputs["Color"], mix.inputs["Color1"])
    if S["engine"] == "cycles":
        world.node_tree.links.new(mix.outputs["Color"], background.inputs["Color"])
    else:
        # EEVEE lets the whole sky light a room as if it had no walls, which turns rooms blue. The camera still
        # sees the sky; what lights the rooms is a soft, slightly warm daylight.
        path = nodes.new("ShaderNodeLightPath")
        seen = nodes.new("ShaderNodeMixRGB")
        seen.inputs["Color1"].default_value = (1.0, 0.94, 0.86, 1.0)
        world.node_tree.links.new(path.outputs["Is Camera Ray"], seen.inputs["Fac"])
        world.node_tree.links.new(mix.outputs["Color"], seen.inputs["Color2"])
        world.node_tree.links.new(seen.outputs["Color"], background.inputs["Color"])
    background.inputs["Strength"].default_value = (0.03 + 0.22 * day) * (1.0 - 0.4 * cloud) * strength
    scene.world = world
    if day > 0.02:
        light = bpy.data.lights.new("Sun", "SUN")
        light.energy = 6.5 * day * (1.0 - 0.8 * cloud) * strength
        light.angle = math.radians(0.6 + 8.0 * cloud)
        light.color = (1.0, 0.93 + 0.07 * day, 0.82 + 0.18 * day)
        sun = bpy.data.objects.new("Sun", light)
        sun.rotation_euler = (math.radians(90.0 - elevation), 0.0, azimuth)
        scene.collection.objects.link(sun)
    report["sky"] = {"hour": hour, "cloud": cloud, "elevation": round(elevation, 1)}


# ---------- what a dressing script may use ----------
def material(name, color=(0.8, 0.8, 0.8), roughness=0.5, metallic=0.0, transmission=0.0, emission=None, strength=0.0, grain=None):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    p = tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    p.inputs["Roughness"].default_value = roughness
    p.inputs["Metallic"].default_value = metallic
    for key in ("Transmission Weight", "Transmission"):
        if key in p.inputs:
            p.inputs[key].default_value = transmission
            break
    if emission is not None:
        for key in ("Emission Color", "Emission"):
            if key in p.inputs:
                p.inputs[key].default_value = (emission[0], emission[1], emission[2], 1.0)
                break
        if "Emission Strength" in p.inputs:
            p.inputs["Emission Strength"].default_value = strength
    if grain in ("wood", "stone", "fabric"):
        # A procedural pattern over the colour: wood grain, stone mottling or a soft weave.
        coord = tree.nodes.new("ShaderNodeTexCoord")
        if grain == "wood":
            tex = tree.nodes.new("ShaderNodeTexWave")
            tex.inputs["Scale"].default_value = 7.0
            tex.inputs["Distortion"].default_value = 2.5
            if "Detail" in tex.inputs:
                tex.inputs["Detail"].default_value = 3.0
        else:
            tex = tree.nodes.new("ShaderNodeTexNoise")
            tex.inputs["Scale"].default_value = 18.0 if grain == "stone" else 120.0
        ramp = tree.nodes.new("ShaderNodeValToRGB")
        dark = 0.84 if grain == "wood" else 0.88
        ramp.color_ramp.elements[0].color = (color[0] * dark, color[1] * dark, color[2] * dark, 1.0)
        ramp.color_ramp.elements[1].color = (color[0], color[1], color[2], 1.0)
        tree.links.new(coord.outputs["Object"], tex.inputs["Vector"])
        tree.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
        tree.links.new(ramp.outputs["Color"], p.inputs["Base Color"])
    return m


def paint(obj, mat):
    if obj.type != "MESH":
        return
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def find(*words):
    words = [w.lower() for w in words]
    return [o for o in scene.objects if o.type == "MESH" and any(w in o.name.lower() for w in words)]


def _placed(obj, name, mat, rotation):
    obj.name = name
    obj.rotation_euler[2] = math.radians(rotation)
    if mat is not None:
        paint(obj, mat)
    return obj


def add_box(name, size, at, mat=None, rotation=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(at[0], at[1], at[2] + size[2] / 2.0))
    obj = bpy.context.active_object
    obj.scale = (size[0], size[1], size[2])
    return _placed(obj, name, mat, rotation)


def add_cylinder(name, radius, height, at, mat=None, rotation=0.0, sides=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=radius, depth=height, location=(at[0], at[1], at[2] + height / 2.0))
    return _placed(bpy.context.active_object, name, mat, rotation)


def add_sphere(name, radius, at, mat=None, squash=1.0):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=(at[0], at[1], at[2] + radius * squash))
    obj = bpy.context.active_object
    obj.scale[2] = squash
    bpy.ops.object.shade_smooth()
    return _placed(obj, name, mat, 0.0)


def add_cone(name, radius, height, at, mat=None):
    bpy.ops.mesh.primitive_cone_add(radius1=radius, depth=height, location=(at[0], at[1], at[2] + height / 2.0))
    return _placed(bpy.context.active_object, name, mat, 0.0)


def add_plane(name, size, at, mat=None, rotation=0.0):
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(at[0], at[1], at[2] + 0.005))
    obj = bpy.context.active_object
    obj.scale = (size[0], size[1], 1.0)
    return _placed(obj, name, mat, rotation)


def area_light(at, size, power, color=(1.0, 0.92, 0.82)):
    data = bpy.data.lights.new("Area", "AREA")
    data.size = size
    data.energy = power
    data.color = color
    light = bpy.data.objects.new("Area", data)
    light.location = at
    scene.collection.objects.link(light)
    return light


def point_light(at, power, color=(1.0, 0.85, 0.65), radius=0.05):
    data = bpy.data.lights.new("Lamp", "POINT")
    data.energy = power
    data.color = color
    data.shadow_soft_size = radius
    light = bpy.data.objects.new("Lamp", data)
    light.location = at
    scene.collection.objects.link(light)
    return light


ROOMS = S["rooms"]
# Each room's ceiling and floor, as modelled: the underside of its ceiling, the top of its floor.
for r in ROOMS:
    for item in inventory:
        if item["name"] == "ceiling_" + r["id"]:
            r["ceiling"] = item["at"][2]
        elif item["name"] == "floor_" + r["id"]:
            r["floor"] = round(item["at"][2] + item["size"][2], 3)


def room(room_id):
    for r in ROOMS:
        if r["id"] == room_id:
            return r
    return None


# ---------- the check, then the dressing ----------
SAFE_MODULES = {"math", "random", "mathutils", "bmesh", "colorsys", "bpy"}
BANNED_NAMES = {"open", "exec", "eval", "compile", "__import__", "globals", "locals", "vars", "getattr", "setattr", "delattr", "input", "breakpoint", "memoryview", "help", "exit", "quit", "os", "sys", "subprocess", "socket", "shutil", "pathlib", "importlib", "ctypes", "builtins", "json", "pickle", "S", "OUT", "report", "save_report", "args"}
BANNED_ATTRS = {"app", "utils", "path", "preferences", "texts", "libraries", "handlers", "filepath", "filepath_raw", "save", "save_render", "save_as_mainfile", "save_mainfile", "load", "reload", "pack", "unpack", "driver_namespace", "wm", "script", "render", "export_scene", "import_scene", "image", "images", "file", "sound", "text", "screen", "window_manager", "register", "unregister", "addon", "addons", "system", "msgbus", "timers"}


def refusal(code):
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return "is not valid Python (line " + str(e.lineno) + ")"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] not in SAFE_MODULES:
                    return "imports " + alias.name
        elif isinstance(node, ast.ImportFrom):
            if (node.module or "").split(".")[0] not in SAFE_MODULES or node.level:
                return "imports from " + str(node.module)
            for alias in node.names:
                if alias.name in BANNED_ATTRS or alias.name in BANNED_NAMES or alias.name.startswith("_") or alias.name == "*":
                    return "imports " + alias.name
        elif isinstance(node, ast.Name) and (node.id in BANNED_NAMES or node.id.startswith("__")):
            return "uses " + node.id
        elif isinstance(node, ast.Attribute) and (node.attr in BANNED_ATTRS or node.attr.startswith(("_", "import_", "export_"))):
            return "touches ." + node.attr
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            return "uses global names"
    return None


def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name.split(".")[0] not in SAFE_MODULES:
        raise ImportError("not allowed: " + name)
    return _builtins.__import__(name, globals, locals, fromlist, level)


SAFE_BUILTINS = {k: getattr(_builtins, k) for k in (
    "abs", "all", "any", "bool", "dict", "enumerate", "filter", "float", "int", "isinstance", "len", "list", "map", "max", "min",
    "print", "range", "reversed", "round", "set", "sorted", "str", "sum", "tuple", "zip", "Exception", "ValueError", "KeyError",
    "IndexError", "TypeError", "AttributeError", "RuntimeError", "ZeroDivisionError", "__build_class__",
) if hasattr(_builtins, k)}
SAFE_BUILTINS["__import__"] = safe_import


def namespace():
    return {
        "__builtins__": SAFE_BUILTINS, "__name__": "dressing", "bpy": bpy, "math": math, "random": random, "Vector": Vector,
        "scene": scene, "ROOMS": ROOMS, "room": room, "HOUR": S["hour"], "MOOD": S.get("mood", ""),
        "material": material, "paint": paint, "find": find, "add_box": add_box, "add_cylinder": add_cylinder,
        "add_sphere": add_sphere, "add_cone": add_cone, "add_plane": add_plane, "area_light": area_light, "point_light": point_light,
    }


def dress(code, by):
    reason = refusal(code)
    if reason:
        return {"by": by, "refused": "The script " + reason + ", so it was not run."}
    random.seed(7)
    try:
        exec(compile(code, "<dressing>", "exec"), namespace())
        return {"by": by}
    except Exception:
        lines = traceback.format_exc().strip().splitlines()
        return {"by": by, "error": " ".join(lines[-3:])[:600]}


# Our own look first (finer materials, light from each ceiling), then the AI's dressing on top of it.
base_outcome = dress(S["defaultDressing"], "default")
outcome = base_outcome
if S.get("dressing"):
    ai = dress(S["dressing"], "ai")
    if ai.get("refused"):
        outcome = dict(base_outcome, refusedAi=ai["refused"])
    else:
        outcome = ai
report["dressing"] = outcome
save_report()

setup_sky(S["hour"], S["cloud"], S.get("sunIntensity", 1.0))
setup_render(S["engine"], S["samples"], S["width"], S["height"])


def camera_at(eye, target, lens):
    data = bpy.data.cameras.new("Camera")
    data.lens = lens
    data.clip_start = 0.05
    cam = bpy.data.objects.new("Camera", data)
    cam.location = Vector(eye)
    cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam


BOXES = []
for o in scene.objects:
    if o.type == "MESH" and o.name != "ground_plane":
        corners = [o.matrix_world @ Vector(c) for c in o.bound_box]
        BOXES.append(([min(c[i] for c in corners) for i in range(3)], [max(c[i] for c in corners) for i in range(3)]))


def clear(p):
    return not any(all(lo[i] - 0.15 < p[i] < hi[i] + 0.15 for i in range(3)) for lo, hi in BOXES)


def free_eye(shot):
    # A camera inside a cupboard or a wall sees black: try the room's other corners, then towards the middle.
    eye, target = list(shot["eye"]), list(shot["target"])
    if clear(eye):
        return eye, target
    for other in shot.get("others", []):
        if clear(other["eye"]):
            return list(other["eye"]), list(other["target"])
    for k in range(1, 6):
        t = k / 6.0
        p = [eye[i] + (target[i] - eye[i]) * t for i in range(2)] + [eye[2]]
        if clear(p):
            return p, target
    return eye, target


def panoramic(cam):
    # A whole sphere round the eye, laid flat (equirectangular): the middle of the picture looks at the target.
    cam.data.type = "PANO"
    for owner in (cam.data, getattr(cam.data, "cycles", None)):
        if owner is not None and hasattr(owner, "panorama_type"):
            owner.panorama_type = "EQUIRECTANGULAR"
            break


if S["mode"] == "stills":
    report["eyes"] = {}
    doors = [o for o in scene.objects if o.name.startswith("door_")]
    for shot in S["shots"]:
        pano = bool(shot.get("pano"))
        eye, target = free_eye(shot)
        if pano:
            # A 360 picture is level, and its doorways are open: they are where you go next.
            target = [target[0], target[1], eye[2]]
        for o in doors:
            o.hide_render = pano
        cam = camera_at(eye, target, shot.get("lens", 18))
        if pano:
            panoramic(cam)
        settings = scene.render.image_settings
        settings.file_format = "JPEG" if pano else "PNG"
        if pano:
            settings.quality = 88
        scene.view_settings.exposure = shot.get("exposure", 0.0)
        scene.render.filepath = os.path.join(OUT, "shot-" + shot["id"] + (".jpg" if pano else ".png"))
        bpy.ops.render.render(write_still=True)
        report["eyes"][shot["id"]] = [round(v, 3) for v in eye]
        report["shots"].append(shot["id"])
        report["done"] = len(report["shots"])
        save_report()
else:
    film = S["film"]
    # The walk goes through doorways, so the door leaves are left out of the film.
    for o in scene.objects:
        if o.name.startswith("door_"):
            o.hide_render = True
    cam = camera_at(film["points"][0], film["looks"][0], film.get("lens", 18))
    look = bpy.data.objects.new("Look", None)
    scene.collection.objects.link(look)
    track = cam.constraints.new("TRACK_TO")
    track.target = look
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    step = film["step"]
    for i, (point, target) in enumerate(zip(film["points"], film["looks"])):
        frame = 1 + i * step
        cam.location = Vector(point)
        cam.keyframe_insert("location", frame=frame)
        look.location = Vector(target)
        look.keyframe_insert("location", frame=frame)
    for obj in (cam, look):
        action = obj.animation_data.action if obj.animation_data else None
        curves = []
        try:
            curves = list(action.fcurves)
        except Exception:
            try:
                for layer in action.layers:
                    for strip in layer.strips:
                        for bag in strip.channelbags:
                            curves.extend(bag.fcurves)
            except Exception:
                curves = []
        for curve in curves:
            for key in curve.keyframe_points:
                key.interpolation = "LINEAR"
    scene.view_settings.exposure = film.get("exposure", 0.0)
    scene.frame_start = 1
    scene.frame_end = 1 + (len(film["points"]) - 1) * step
    scene.render.fps = film["fps"]
    settings = scene.render.image_settings
    try:
        settings.media_type = "VIDEO"
    except Exception:
        pass
    settings.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    try:
        scene.render.ffmpeg.constant_rate_factor = "HIGH"
    except Exception:
        pass
    scene.render.filepath = os.path.join(OUT, "film")

    # Each frame done, for the progress bar.
    def frame_done(*_):
        report["done"] = report.get("done", 0) + 1
        if report["done"] % 12 == 0:
            save_report()

    bpy.app.handlers.render_post.append(frame_done)
    bpy.ops.render.render(animation=True)
    report["done"] = 1
    save_report()
`;
