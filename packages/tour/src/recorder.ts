/**
 * Records a guided tour to an MP4, inside the page, with the browser's own H.264 encoder. Frames are
 * stepped one at a time, so the video is smooth even when rendering is much slower than real time.
 * Loaded by `@project/media` into a tour opened with `?capture`.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Tour } from './index.js';

export interface RecordOptions {
  uploadUrl: string;
  fps: number;
  /** Seconds of video the walk should fill, between the title and the closing card. */
  walkSeconds?: number;
  bitrate: number;
  fontFamily: string;
  title: string;
  subtitle?: string;
  closingLines: string[];
  notice: string;
}

const TITLE_SECONDS = 3;
const END_SECONDS = 3.5;
const FADE_SECONDS = 0.6;
const DEFAULT_SPEED = 0.7;
const SLOWEST = 0.5;
const FASTEST = 2.5;

declare global {
  interface Window {
    recordProgress?: number;
    recordTour?: (opts: RecordOptions) => Promise<{ seconds: number; frames: number; bytes: number }>;
  }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const trial = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(trial).width > width) {
      lines.push(line);
      line = word;
    } else line = trial;
  }
  if (line) lines.push(line);
  return lines;
}

window.recordTour = async (opts) => {
  const tour = (window as unknown as { tour: Tour }).tour;
  const source = tour.capture.canvas;
  const [width, height] = [source.width, source.height];
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const ctx = output.getContext('2d', { alpha: false })!;
  const unit = Math.min(width, height) / 720;
  const font = (weight: number, size: number) => `${weight} ${Math.round(size * unit)}px "${opts.fontFamily}", system-ui, sans-serif`;

  const config: VideoEncoderConfig = { codec: 'avc1.640028', width, height, bitrate: opts.bitrate, framerate: opts.fps, latencyMode: 'quality' };
  const support = await VideoEncoder.isConfigSupported(config);
  if (!support.supported) throw new Error('This browser has no H.264 encoder. Use Google Chrome rather than Chromium.');
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width, height, frameRate: opts.fps }, fastStart: 'in-memory' });
  let failure: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (error) => {
      failure = error;
    },
  });
  encoder.configure(config);

  const tourSeconds = tour.state().guided?.duration ?? 0;
  if (tourSeconds <= 0) throw new Error('The tour has no route to record.');
  // Walking pace stays believable, so a duration far from the route's natural length is not honoured exactly.
  const speed = Math.max(SLOWEST, Math.min(FASTEST, tourSeconds / (opts.walkSeconds ?? tourSeconds / DEFAULT_SPEED)));
  const walkSeconds = tourSeconds / speed;
  const total = TITLE_SECONDS + walkSeconds + END_SECONDS;
  const frames = Math.round(total * opts.fps);
  const dt = 1 / opts.fps;

  let caption = '';
  let captionSince = 0;
  for (let i = 0; i < frames; i++) {
    const time = i / opts.fps;
    const walking = time >= TITLE_SECONDS && time < TITLE_SECONDS + walkSeconds;
    const frame = tour.capture.step(walking ? dt * speed : 0);
    ctx.drawImage(source, 0, 0, width, height);

    if (walking && frame.roomLabel && frame.roomLabel !== caption) {
      caption = frame.roomLabel;
      captionSince = time;
    }
    if (walking && caption) {
      const alpha = Math.min(1, (time - captionSince) / 0.4);
      ctx.font = font(600, 30);
      const pad = 18 * unit;
      const textWidth = ctx.measureText(caption).width;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(16,20,24,.72)';
      ctx.beginPath();
      ctx.roundRect(28 * unit, height - 92 * unit, textWidth + pad * 2, 54 * unit, 8 * unit);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(caption, 28 * unit + pad, height - 65 * unit);
      ctx.globalAlpha = 1;
    }

    // Always on screen: this is a model of a proposal, not a photograph of a finished home.
    ctx.font = font(400, 15);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.shadowColor = 'rgba(0,0,0,.7)';
    ctx.shadowBlur = 4 * unit;
    ctx.fillText(opts.notice, width - 20 * unit, height - 16 * unit);
    ctx.shadowBlur = 0;

    const card = (alpha: number, headline: string, lines: string[]) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#14191e';
      ctx.fillRect(0, 0, width, height);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.font = font(700, 50);
      const heads = wrap(ctx, headline, width * 0.84);
      const size = 62 * unit;
      const block = heads.length * size + lines.length * 40 * unit;
      let y = (height - block) / 2 + size / 2;
      for (const line of heads) {
        ctx.fillText(line, width / 2, y);
        y += size;
      }
      ctx.font = font(400, 26);
      ctx.fillStyle = '#cfd6dc';
      for (const line of lines) {
        ctx.fillText(line, width / 2, y, width * 0.9);
        y += 40 * unit;
      }
      ctx.globalAlpha = 1;
    };
    if (time < TITLE_SECONDS) card(Math.min(1, (TITLE_SECONDS - time) / FADE_SECONDS), opts.title, opts.subtitle ? [opts.subtitle] : []);
    const closing = time - (total - END_SECONDS);
    if (closing > 0 && (opts.closingLines.length > 0 || opts.title)) card(Math.min(1, closing / FADE_SECONDS), opts.title, opts.closingLines);

    const videoFrame = new VideoFrame(output, { timestamp: Math.round(time * 1e6), duration: Math.round(1e6 / opts.fps) });
    encoder.encode(videoFrame, { keyFrame: i % (opts.fps * 2) === 0 });
    videoFrame.close();
    while (encoder.encodeQueueSize > 4) await new Promise((done) => setTimeout(done, 5));
    if (failure) throw failure;
    window.recordProgress = i / frames;
    if (i % 15 === 0) await new Promise((done) => setTimeout(done));
  }
  await encoder.flush();
  encoder.close();
  muxer.finalize();
  const { buffer } = muxer.target;
  const response = await fetch(opts.uploadUrl, { method: 'POST', body: buffer });
  if (!response.ok) throw new Error(`Could not hand back the video: ${response.status}`);
  return { seconds: total, frames, bytes: buffer.byteLength };
};
