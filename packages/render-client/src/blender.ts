import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EnqueueReq, ProviderStatus, RenderProvider } from './client.js';

/** GPU seconds each preset is planned to use. A preview must answer within 15 s (F-061). */
export const PRESET_GPU_SECONDS = { preview: 15, final: 600 } as const;

/** The size and quality of each preset. */
const PRESETS = {
  preview: { width: 640, height: 400, samples: 16 },
  final: { width: 1920, height: 1200, samples: 256 },
} as const;

/**
 * The script Blender runs. It reads every setting from one JSON file, so nothing a user wrote is
 * ever pasted into Python source.
 */
export const BLENDER_SCRIPT = String.raw`import bpy, json, math, sys
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
settings = json.load(open(args[0], encoding="utf-8"))

bpy.ops.wm.read_factory_settings(use_empty=True)
if settings["sourceKind"] == "blend":
    bpy.ops.wm.open_mainfile(filepath=settings["source"])
else:
    bpy.ops.import_scene.gltf(filepath=settings["source"])

scene = bpy.context.scene
if settings["engine"] == "cycles":
    scene.render.engine = "CYCLES"
    scene.cycles.samples = settings["samples"]
    scene.cycles.device = "GPU"
    scene.cycles.use_denoising = True
else:
    # Blender 4.2 to 4.x calls it BLENDER_EEVEE_NEXT. Other versions call it BLENDER_EEVEE.
    try:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    except TypeError:
        scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = settings["samples"]

scene.render.resolution_x = settings["width"]
scene.render.resolution_y = settings["height"]
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = settings["output"]

world = bpy.data.worlds.new("Sky")
world.use_nodes = True
background = world.node_tree.nodes["Background"]
background.inputs[0].default_value = (0.75, 0.85, 1.0, 1.0)
background.inputs[1].default_value = 0.6 * settings["sunIntensity"]
scene.world = world

sun_data = bpy.data.lights.new("Sun", "SUN")
sun_data.energy = 3.0 * settings["sunIntensity"]
sun = bpy.data.objects.new("Sun", sun_data)
sun.rotation_euler = (math.radians(50), 0, math.radians(35))
scene.collection.objects.link(sun)

camera_data = bpy.data.cameras.new("Camera")
camera_data.lens = 18
camera = bpy.data.objects.new("Camera", camera_data)
camera.location = Vector(settings["eye"])
direction = Vector(settings["target"]) - Vector(settings["eye"])
camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(camera)
scene.camera = camera

bpy.ops.render.render(write_still=True)
`;

interface Spawned {
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(): unknown;
}

export type BlenderRunner = (blenderPath: string, args: string[]) => Spawned;

interface Running {
  dir: string;
  output: string;
  process: Spawned;
  outcome?: { ok: true } | { ok: false; message: string };
}

const defaultRunner: BlenderRunner = (path, args) => spawn(path, args, { stdio: 'ignore' });

/**
 * F-061: renders with a Blender program on this machine, or on the graphics server this app is
 * deployed to. A hosted render service would be another `RenderProvider`.
 */
export function createBlenderProvider(opts: { blenderPath: string; workDir: string; run?: BlenderRunner }): RenderProvider {
  const running = new Map<string, Running>();
  const run = opts.run ?? defaultRunner;
  mkdirSync(opts.workDir, { recursive: true });

  return {
    id: 'blender',
    estimateGpuSeconds: (req: EnqueueReq) => PRESET_GPU_SECONDS[req.preset],

    async submit(req) {
      const dir = mkdtempSync(join(opts.workDir, 'render-'));
      const output = join(dir, 'frame.png');
      const scriptPath = join(dir, 'render.py');
      const settingsPath = join(dir, 'settings.json');
      const preset = PRESETS[req.preset];
      writeFileSync(scriptPath, BLENDER_SCRIPT);
      writeFileSync(
        settingsPath,
        JSON.stringify({
          source: req.source.path,
          sourceKind: req.source.kind,
          engine: req.engine === 'cycles' ? 'cycles' : 'eevee',
          samples: preset.samples,
          width: preset.width,
          height: preset.height,
          output,
          eye: req.camera.eye,
          target: req.camera.target,
          sunIntensity: req.sunIntensity ?? 1,
        }),
      );
      const process = run(opts.blenderPath, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', scriptPath, '--', settingsPath]);
      const job: Running = { dir, output, process };
      const id = dir;
      running.set(id, job);
      process.on('error', (error) => {
        job.outcome = { ok: false, message: `Blender could not start: ${error.message}` };
      });
      process.on('exit', (code) => {
        job.outcome ??= code === 0 ? { ok: true } : { ok: false, message: `Blender stopped with exit code ${code}.` };
      });
      return id;
    },

    async status(id): Promise<ProviderStatus> {
      const job = running.get(id);
      if (!job) return { state: 'failed', message: 'This render is no longer known.' };
      if (!job.outcome) return { state: 'running' };
      if (!job.outcome.ok) {
        rmSync(job.dir, { recursive: true, force: true });
        running.delete(id);
        return { state: 'failed', message: job.outcome.message };
      }
      if (!existsSync(job.output)) return { state: 'failed', message: 'Blender finished without writing a picture.' };
      const image = readFileSync(job.output);
      rmSync(job.dir, { recursive: true, force: true });
      running.delete(id);
      return { state: 'succeeded', result: { image } };
    },

    async cancel(id) {
      const job = running.get(id);
      if (!job) return;
      job.outcome ??= { ok: false, message: 'Cancelled.' };
      job.process.kill();
    },
  };
}
