/**
 * F-279: films a design from inside its own walkthrough, to an MP4 with words and music, using the browser's own
 * encoders. Frames are stepped one at a time, so the film is smooth however slowly they are drawn. Loaded by
 * `@openarch3d/media` into a tour opened with `?capture&film`.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { cameraAt, type FilmMade, type FilmScript, type P3 } from './film.js';
import type { Tour } from './index.js';

export interface RecordOptions {
  script: FilmScript;
  uploadUrl: string;
  /** A WAV file, as long as it likes: it is cut to the film. */
  musicUrl?: string;
  fps: number;
  bitrate: number;
  fontFamily: string;
}

declare global {
  interface Window {
    recordProgress?: number;
    recordFilm?: (opts: RecordOptions) => Promise<FilmMade>;
  }
}

const FADE = 0.6;
const CUT = 0.35;
const SOUND_RATE = 48_000;

/** The first picture format this browser can write. H.264 plays everywhere; the others are for Chromium without it. */
async function videoFormat(width: number, height: number, fps: number, bitrate: number) {
  const formats = [
    { codec: 'avc1.640028', name: 'avc' },
    { codec: 'avc1.4d0028', name: 'avc' },
    { codec: 'vp09.00.40.08', name: 'vp9' },
    { codec: 'av01.0.08M.08', name: 'av1' },
  ] as const;
  for (const { codec, name } of formats) {
    const config: VideoEncoderConfig = { codec, width, height, bitrate, framerate: fps, latencyMode: 'quality' };
    if ((await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) return { config, name };
  }
  throw new Error('This browser cannot write video. Install Google Chrome.');
}

interface Sound {
  codec: 'aac' | 'opus';
  chunks: { chunk: EncodedAudioChunk; meta: EncodedAudioChunkMetadata | undefined }[];
}

/** The music, cut and faded to the film's length and encoded before the first picture. */
async function encodeMusic(url: string, seconds: number): Promise<Sound | null> {
  for (const { codec, name } of [{ codec: 'mp4a.40.2', name: 'aac' }, { codec: 'opus', name: 'opus' }] as const) {
    const config: AudioEncoderConfig = { codec, sampleRate: SOUND_RATE, numberOfChannels: 2, bitrate: 160_000 };
    if (!(await AudioEncoder.isConfigSupported(config).catch(() => null))?.supported) continue;
    const offline = new OfflineAudioContext(2, Math.ceil(seconds * SOUND_RATE), SOUND_RATE);
    const source = offline.createBufferSource();
    source.buffer = await offline.decodeAudioData(await (await fetch(url)).arrayBuffer());
    const volume = offline.createGain();
    // It fades away under the closing card, wherever the film ends.
    volume.gain.setValueAtTime(1, Math.max(0, seconds - 2.5));
    volume.gain.linearRampToValueAtTime(0, seconds);
    source.connect(volume).connect(offline.destination);
    source.start();
    const sound = await offline.startRendering();
    const chunks: Sound['chunks'] = [];
    let failure: Error | null = null;
    const encoder = new AudioEncoder({ output: (chunk, meta) => chunks.push({ chunk, meta }), error: (error) => (failure = error) });
    encoder.configure(config);
    const block = SOUND_RATE / 10;
    for (let at = 0; at < sound.length; at += block) {
      const frames = Math.min(block, sound.length - at);
      const data = new Float32Array(frames * 2);
      data.set(sound.getChannelData(0).subarray(at, at + frames), 0);
      data.set(sound.getChannelData(1).subarray(at, at + frames), frames);
      const part = new AudioData({ format: 'f32-planar', sampleRate: SOUND_RATE, numberOfFrames: frames, numberOfChannels: 2, timestamp: Math.round((at / SOUND_RATE) * 1e6), data });
      encoder.encode(part);
      part.close();
    }
    await encoder.flush();
    encoder.close();
    if (failure) throw failure;
    return { codec: name, chunks };
  }
  return null;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const trial = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(trial).width > width) {
      lines.push(line);
      line = word;
    } else line = trial;
  }
  if (line) lines.push(line);
  return lines;
}
const clamp = (v: number) => Math.max(0, Math.min(1, v));

window.recordFilm = async ({ script, uploadUrl, musicUrl, fps, bitrate, fontFamily }) => {
  const { capture } = (window as unknown as { tour: Tour }).tour;
  const source = capture.canvas;
  const [width, height] = [source.width, source.height];
  const tall = height > width;
  const unit = Math.min(width, height) / 720;
  const output = document.createElement('canvas');
  const last = document.createElement('canvas');
  output.width = last.width = width;
  output.height = last.height = height;
  const ctx = output.getContext('2d', { alpha: false })!;
  const keep = last.getContext('2d', { alpha: false })!;
  const font = (weight: number, size: number) => `${weight} ${Math.round(size * unit)}px "${fontFamily}", system-ui, sans-serif`;

  const { shots } = script;
  if (shots.length === 0) throw new Error('There is nothing to film.');
  const starts: number[] = [];
  let filmed = 0;
  for (const shot of shots) {
    starts.push(filmed);
    filmed += shot.seconds;
  }
  const total = filmed + script.closingSeconds;
  const frames = Math.round(total * fps);

  const sound = musicUrl ? await encodeMusic(musicUrl, total).catch(() => null) : null;
  const format = await videoFormat(width, height, fps, bitrate);
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: format.name, width, height, frameRate: fps },
    ...(sound ? { audio: { codec: sound.codec, sampleRate: SOUND_RATE, numberOfChannels: 2 } } : {}),
    fastStart: 'in-memory',
  });
  let failure: Error | null = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (error) => (failure = error) });
  encoder.configure(format.config);

  const side = 44 * unit;
  // Reels and Shorts cover the foot of a tall picture with their own buttons.
  const foot = height - (tall ? height * 0.16 : 44 * unit);
  const lines = (text: string, weight: number, size: number, y: number, alpha: number, color: string): number => {
    ctx.font = font(weight, size);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const line of wrap(ctx, text, width * 0.84).slice(0, 4)) {
      ctx.fillText(line, width / 2, y);
      y += size * 1.25 * unit;
    }
    ctx.globalAlpha = 1;
    return y;
  };
  const title = (time: number) => {
    const shown = clamp(time / 0.5) * clamp((script.titleSeconds - time) / FADE);
    if (shown <= 0) return;
    ctx.globalAlpha = shown * 0.45;
    ctx.fillStyle = '#0c0b0a';
    ctx.fillRect(0, 0, width, height);
    ctx.font = font(700, 58);
    const rows = wrap(ctx, script.title, width * 0.84).slice(0, 4).length;
    const y = lines(script.title, 700, 58, height / 2 - ((rows - 1) * 58 * 1.25 * unit) / 2 - (script.subtitle ? 22 * unit : 0), shown, '#fff');
    if (script.subtitle) lines(script.subtitle, 400, 28, y - 8 * unit, shown * clamp((time - 0.3) / 0.5), '#ece7de');
  };
  const caption = (text: string, since: number, left: number) => {
    const shown = clamp(since / 0.4) * clamp(left / 0.3);
    if (!text || shown <= 0) return;
    ctx.font = font(600, 30);
    const rows = wrap(ctx, text, width - 2 * side - 40 * unit).slice(0, 3);
    const wide = Math.max(...rows.map((row) => ctx.measureText(row).width)) + 40 * unit;
    const high = rows.length * 38 * unit + 20 * unit;
    ctx.globalAlpha = shown;
    ctx.fillStyle = 'rgba(16,15,13,.68)';
    ctx.beginPath();
    ctx.roundRect(side, foot - high, wide, high, 12 * unit);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    rows.forEach((row, i) => ctx.fillText(row, side + 20 * unit, foot - high + (29 + i * 38) * unit));
    ctx.globalAlpha = 1;
  };
  const closing = (since: number) => {
    ctx.globalAlpha = clamp(since / FADE);
    ctx.fillStyle = '#171512';
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.font = font(700, 46);
    const rows = wrap(ctx, script.closing, width * 0.84).slice(0, 4).length;
    lines(script.closing, 700, 46, height / 2 - ((rows - 1) * 46 * 1.25 * unit) / 2, clamp((since - 0.3) / 0.6), '#fff');
  };
  const notice = () => {
    ctx.font = font(400, 14);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const wide = ctx.measureText(script.notice).width;
    const y = tall ? 34 * unit : height - 22 * unit;
    ctx.fillStyle = 'rgba(16,15,13,.5)';
    ctx.beginPath();
    ctx.roundRect(width - 20 * unit - wide - 16 * unit, y - 12 * unit, wide + 16 * unit, 24 * unit, 6 * unit);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.fillText(script.notice, width - 28 * unit, y);
  };

  const dt = 1 / fps;
  let current = -1;
  let stand: { eye: P3; target: P3 } = { eye: [0, 0, 0], target: [0, 1, 0] };
  let heard = 0;
  for (let i = 0; i < frames; i++) {
    const time = i / fps;
    const index = Math.max(0, starts.findLastIndex((start) => start <= time));
    const shot = shots[index]!;
    const since = time - starts[index]!;
    if (index !== current) {
      if (current >= 0) keep.drawImage(source, 0, 0);
      stand = shot.roomId ? capture.stand(shot.roomId) : shot.from!;
      capture.lens(shot.roomId ? (tall ? 82 : 64) : tall ? 62 : 46);
      const first = cameraAt(stand.eye, stand.target, shot.move, !shot.roomId, 0);
      capture.film(first.eye, first.target, 0, !shot.roomId);
      // What loads near the camera, such as trees and road markings, is there before the shot starts.
      await capture.settle();
      current = index;
    }
    // Under the closing card the last picture holds still, and is not drawn once it is covered.
    if (time < filmed + FADE) {
      const pose = cameraAt(stand.eye, stand.target, shot.move, !shot.roomId, since / shot.seconds);
      capture.film(pose.eye, pose.target, dt, !shot.roomId);
      ctx.drawImage(source, 0, 0, width, height);
    }
    if (index > 0 && since < CUT) {
      ctx.globalAlpha = 1 - since / CUT;
      ctx.drawImage(last, 0, 0);
      ctx.globalAlpha = 1;
    }
    if (time < script.titleSeconds) title(time);
    else if (time < filmed) caption(shot.caption, Math.min(since, time - script.titleSeconds), shot.seconds - since);
    if (time >= filmed) closing(time - filmed);
    notice();

    const picture = new VideoFrame(output, { timestamp: Math.round(time * 1e6), duration: Math.round(1e6 / fps) });
    encoder.encode(picture, { keyFrame: i % (fps * 2) === 0 });
    picture.close();
    // Sound goes in beside the pictures it is heard with.
    while (sound && heard < sound.chunks.length && sound.chunks[heard]!.chunk.timestamp <= time * 1e6) {
      const { chunk, meta } = sound.chunks[heard++]!;
      muxer.addAudioChunk(chunk, meta);
    }
    while (encoder.encodeQueueSize > 4) await new Promise((done) => setTimeout(done, 5));
    if (failure) throw failure;
    // Let the page breathe, so it can say how far it is and load what is near.
    if (i % 4 === 0) await new Promise((done) => setTimeout(done));
    window.recordProgress = (i + 1) / frames;
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  while (sound && heard < sound.chunks.length) {
    const { chunk, meta } = sound.chunks[heard++]!;
    muxer.addAudioChunk(chunk, meta);
  }
  muxer.finalize();
  const response = await fetch(uploadUrl, { method: 'POST', body: muxer.target.buffer });
  if (!response.ok) throw new Error(`Could not hand back the film: ${response.status}`);
  return { seconds: total, sound: sound !== null };
};
