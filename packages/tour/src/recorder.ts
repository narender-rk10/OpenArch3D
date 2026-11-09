/**
 * Records a guided tour, or an advert made of short shots, to an MP4, inside the page, with the browser's
 * own H.264 encoder. Frames are stepped one at a time, so the video is smooth even when rendering is much
 * slower than real time. Loaded by `@openarch3d/media` into a tour opened with `?capture`.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Tour, TourShot } from './index.js';

interface Safe {
  top: number;
  bottom: number;
  side: number;
}

interface EncodeOptions {
  uploadUrl: string;
  fps: number;
  bitrate: number;
  fontFamily: string;
  /** Always on screen: the pictures are of a proposal, not of a finished home. */
  notice: string;
  /** Share of the frame each platform covers, which text keeps clear of. */
  safe?: Safe;
}

export interface RecordOptions extends EncodeOptions {
  /** Seconds of video the walk should fill, between the title and the closing card. */
  walkSeconds?: number;
  title: string;
  subtitle?: string;
  closingLines: string[];
}

/** One shot of an advert. A `title` shot carries the headline, and a `facts` shot the plan's numbers. */
export interface AdShot {
  shot: TourShot;
  seconds: number;
  kind: 'title' | 'room' | 'facts';
  label?: string;
}

export interface AdOptions extends EncodeOptions {
  shots: AdShot[];
  headline: string;
  subtitle?: string;
  /** Short lines from the compiled plan, such as "3 Bedrooms". */
  facts: string[];
  closingSeconds: number;
  closing: {
    brand?: string;
    /** Checked by the server: only a PNG or JPEG data URL. */
    logoDataUrl?: string;
    callToAction?: string;
    lines: string[];
    accent: string;
  };
}

export interface RecordedSegment {
  from: number;
  to: number;
  kind: 'title' | 'room' | 'facts' | 'closing';
  label?: string;
}

type Recorded = { seconds: number; frames: number; bytes: number; segments: RecordedSegment[] };

const TITLE_SECONDS = 3;
const END_SECONDS = 3.5;
const FADE_SECONDS = 0.6;
const DEFAULT_SPEED = 0.7;
const SLOWEST = 0.5;
const FASTEST = 2.5;
/** An advert cuts quickly between shots, with a short blend so a cut does not jar. */
const CUT_SECONDS = 0.3;
const FACT_STAGGER = 0.35;

declare global {
  interface Window {
    recordProgress?: number;
    recordTour?: (opts: RecordOptions) => Promise<Recorded>;
    recordAd?: (opts: AdOptions) => Promise<Recorded>;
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

/** Dark text on a light brand colour, white on a dark one. */
function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.4 ? '#14191e' : '#ffffff';
}

/** The canvas, the encoder and the drawing helpers both kinds of video share. */
async function studio(opts: EncodeOptions, source: HTMLCanvasElement) {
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

  const safeX = Math.max(28 * unit, (opts.safe?.side ?? 0) * width);
  const safeTop = Math.max(28 * unit, (opts.safe?.top ?? 0) * height);
  const safeBottom = Math.max(38 * unit, (opts.safe?.bottom ?? 0) * height);
  // The notice sits just above the strip a platform covers, so it is always seen, and other words sit above it.
  const noticeY = height - safeBottom - 10 * unit;
  const bottom = height - safeBottom - 44 * unit;

  return {
    ctx,
    output,
    width,
    height,
    unit,
    font,
    safeX,
    safeTop,
    bottom,
    /** A room name in a dark chip, low on the left. */
    caption(text: string, alpha: number) {
      ctx.font = font(600, 30);
      const pad = 18 * unit;
      const textWidth = ctx.measureText(text).width;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(16,20,24,.72)';
      ctx.beginPath();
      ctx.roundRect(safeX, bottom - 54 * unit, textWidth + pad * 2, 54 * unit, 8 * unit);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(text, safeX + pad, bottom - 27 * unit);
      ctx.globalAlpha = 1;
    },
    notice() {
      ctx.font = font(400, 15);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      const room = width - 2 * safeX;
      const textWidth = Math.min(room, ctx.measureText(opts.notice).width);
      // A dark band behind it, so it reads on a white floor as well as on grass.
      ctx.fillStyle = 'rgba(16,20,24,.55)';
      ctx.beginPath();
      ctx.roundRect(width - safeX - textWidth - 8 * unit, noticeY - 12 * unit, textWidth + 16 * unit, 24 * unit, 5 * unit);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.fillText(opts.notice, width - safeX, noticeY, room);
    },
    async encode(i: number) {
      const time = i / opts.fps;
      const frame = new VideoFrame(output, { timestamp: Math.round(time * 1e6), duration: Math.round(1e6 / opts.fps) });
      encoder.encode(frame, { keyFrame: i % (opts.fps * 2) === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 4) await new Promise((done) => setTimeout(done, 5));
      if (failure) throw failure;
      if (i % 15 === 0) await new Promise((done) => setTimeout(done));
    },
    async finish(): Promise<number> {
      await encoder.flush();
      encoder.close();
      muxer.finalize();
      const { buffer } = muxer.target;
      const response = await fetch(opts.uploadUrl, { method: 'POST', body: buffer });
      if (!response.ok) throw new Error(`Could not hand back the video: ${response.status}`);
      return buffer.byteLength;
    },
  };
}

window.recordTour = async (opts) => {
  const tour = (window as unknown as { tour: Tour }).tour;
  const source = tour.capture.canvas;
  const s = await studio(opts, source);
  const { ctx, width, height, unit, font } = s;

  const tourSeconds = tour.state().guided?.duration ?? 0;
  if (tourSeconds <= 0) throw new Error('The tour has no route to record.');
  // Walking pace stays believable, so a duration far from the route's natural length is not honoured exactly.
  const speed = Math.max(SLOWEST, Math.min(FASTEST, tourSeconds / (opts.walkSeconds ?? tourSeconds / DEFAULT_SPEED)));
  const walkSeconds = tourSeconds / speed;
  const total = TITLE_SECONDS + walkSeconds + END_SECONDS;
  const frames = Math.round(total * opts.fps);
  const dt = 1 / opts.fps;
  const segments: RecordedSegment[] = [{ from: 0, to: TITLE_SECONDS, kind: 'title' }];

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
      const open = segments.at(-1)!;
      if (open.kind === 'room') open.to = time;
      segments.push({ from: time, to: TITLE_SECONDS + walkSeconds, kind: 'room', label: caption });
    }
    if (walking && caption) s.caption(caption, Math.min(1, (time - captionSince) / 0.4));
    s.notice();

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

    await s.encode(i);
    window.recordProgress = i / frames;
  }
  const bytes = await s.finish();
  segments.push({ from: total - END_SECONDS, to: total, kind: 'closing' });
  return { seconds: total, frames, bytes, segments };
};

window.recordAd = async (opts) => {
  const tour = (window as unknown as { tour: Tour }).tour;
  if (opts.shots.length === 0) throw new Error('The advert has no shots.');
  const source = tour.capture.canvas;
  const s = await studio(opts, source);
  const { ctx, width, height, unit, font, safeX, safeTop, bottom } = s;
  const accent = opts.closing.accent;
  const onAccent = inkOn(accent);
  const portrait = height > width;

  let logo: HTMLImageElement | undefined;
  if (opts.closing.logoDataUrl?.startsWith('data:image/')) {
    logo = new Image();
    logo.src = opts.closing.logoDataUrl;
    await logo.decode().catch(() => {
      logo = undefined;
    });
  }

  // The previous shot's last frame, blended over the start of the next one.
  const previous = document.createElement('canvas');
  previous.width = width;
  previous.height = height;
  const keep = previous.getContext('2d')!;

  const starts: number[] = [];
  let shotsEnd = 0;
  for (const shot of opts.shots) {
    starts.push(shotsEnd);
    shotsEnd += shot.seconds;
  }
  const total = shotsEnd + opts.closingSeconds;
  const frames = Math.round(total * opts.fps);
  const dt = 1 / opts.fps;
  const segments: RecordedSegment[] = opts.shots.map((shot, i) => ({ from: starts[i]!, to: starts[i]! + shot.seconds, kind: shot.kind, ...(shot.label ? { label: shot.label } : {}) }));

  const headline = (since: number) => {
    const rise = Math.min(1, since / 0.6);
    const lift = (1 - rise * (2 - rise)) * 30 * unit;
    const maxWidth = width - 2 * safeX;
    ctx.font = font(700, portrait ? 58 : 52);
    const heads = wrap(ctx, opts.headline, maxWidth).slice(0, 3);
    const headSize = (portrait ? 66 : 60) * unit;
    ctx.font = font(400, 28);
    const subs = opts.subtitle ? wrap(ctx, opts.subtitle, maxWidth).slice(0, 2) : [];
    const subSize = 38 * unit;
    const block = heads.length * headSize + subs.length * subSize;
    // A soft dark wash under the words, so they read on any picture.
    const fade = ctx.createLinearGradient(0, bottom - block - 120 * unit, 0, height);
    fade.addColorStop(0, 'rgba(10,13,16,0)');
    fade.addColorStop(1, 'rgba(10,13,16,.78)');
    ctx.globalAlpha = rise;
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, width, height);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = accent;
    ctx.fillRect(safeX, bottom - block - 26 * unit + lift, 72 * unit, 7 * unit);
    let y = bottom - block + headSize * 0.8 + lift;
    ctx.font = font(700, portrait ? 58 : 52);
    ctx.fillStyle = '#fff';
    for (const line of heads) {
      ctx.fillText(line, safeX, y);
      y += headSize;
    }
    ctx.font = font(400, 28);
    ctx.fillStyle = '#e3e8ec';
    for (const line of subs) {
      ctx.fillText(line, safeX, y - headSize + subSize + 6 * unit);
      y += subSize;
    }
    ctx.globalAlpha = 1;
  };

  const facts = (since: number) => {
    ctx.font = font(600, 32);
    const pad = 20 * unit;
    const tall = 60 * unit;
    const gap = 14 * unit;
    let y = bottom - opts.facts.length * (tall + gap) + gap;
    opts.facts.forEach((line, i) => {
      const show = Math.max(0, Math.min(1, (since - i * FACT_STAGGER) / 0.35));
      if (show === 0) return;
      const slide = (1 - show) * 40 * unit;
      ctx.globalAlpha = show;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(safeX - slide, y, Math.min(width - 2 * safeX, ctx.measureText(line).width + pad * 2), tall, tall / 2);
      ctx.fill();
      ctx.fillStyle = onAccent;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(line, safeX - slide + pad, y + tall / 2, width - 2 * safeX - pad * 2);
      y += tall + gap;
    });
    ctx.globalAlpha = 1;
  };

  const brandChip = () => {
    const brand = opts.closing.brand;
    if (!brand && !logo) return;
    ctx.font = font(600, 22);
    const pad = 14 * unit;
    const tall = 48 * unit;
    const logoWidth = logo ? Math.min(140 * unit, (logo.width / logo.height) * (tall - pad)) : 0;
    const textWidth = brand ? ctx.measureText(brand).width : 0;
    const chipWidth = Math.min(width - 2 * safeX, pad * 2 + logoWidth + (logo && brand ? pad : 0) + textWidth);
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.beginPath();
    ctx.roundRect(safeX, safeTop, chipWidth, tall, 8 * unit);
    ctx.fill();
    if (logo) ctx.drawImage(logo, safeX + pad, safeTop + pad / 2, logoWidth, tall - pad);
    if (brand) {
      ctx.fillStyle = '#14191e';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(brand, safeX + pad + logoWidth + (logo ? pad : 0), safeTop + tall / 2, chipWidth - pad * 2 - logoWidth);
    }
  };

  const closingCard = (alpha: number, since: number) => {
    const { brand, callToAction, lines } = opts.closing;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, width, height);
    const rise = Math.min(1, since / 0.5);
    ctx.globalAlpha = alpha * rise;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxWidth = width - 2 * safeX;
    const logoHeight = logo ? (portrait ? 150 : 110) * unit : 0;
    const logoWidth = logo ? Math.min(maxWidth * 0.6, (logo.width / logo.height) * logoHeight) : 0;
    ctx.font = font(700, 46);
    const brandLines = brand ? wrap(ctx, brand, maxWidth).slice(0, 2) : [];
    const ctaHeight = callToAction ? 76 * unit : 0;
    const block = (logo ? logoHeight + 28 * unit : 0) + brandLines.length * 56 * unit + (callToAction ? ctaHeight + 34 * unit : 0) + lines.length * 40 * unit;
    let y = (height - block) / 2 + (1 - rise) * 20 * unit;
    if (logo) {
      // A white plate, because a logo is usually drawn for a light page.
      const plate = 14 * unit;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.roundRect(width / 2 - logoWidth / 2 - plate, y - plate, logoWidth + plate * 2, logoHeight + plate * 2, 10 * unit);
      ctx.fill();
      ctx.drawImage(logo, width / 2 - logoWidth / 2, y, logoWidth, logoHeight);
      y += logoHeight + 28 * unit;
    }
    ctx.fillStyle = onAccent;
    ctx.font = font(700, 46);
    for (const line of brandLines) {
      ctx.fillText(line, width / 2, y + 28 * unit, maxWidth);
      y += 56 * unit;
    }
    if (callToAction) {
      y += 18 * unit;
      ctx.font = font(700, 34);
      const buttonWidth = Math.min(maxWidth, ctx.measureText(callToAction).width + 64 * unit);
      ctx.fillStyle = onAccent;
      ctx.beginPath();
      ctx.roundRect(width / 2 - buttonWidth / 2, y, buttonWidth, ctaHeight, ctaHeight / 2);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillText(callToAction, width / 2, y + ctaHeight / 2, buttonWidth - 40 * unit);
      y += ctaHeight + 16 * unit;
    }
    ctx.fillStyle = onAccent;
    ctx.font = font(400, 28);
    for (const line of lines) {
      ctx.fillText(line, width / 2, y + 20 * unit, maxWidth);
      y += 40 * unit;
    }
    ctx.globalAlpha = 1;
  };

  let current = -1;
  for (let i = 0; i < frames; i++) {
    const time = i / opts.fps;
    const inShots = time < shotsEnd;
    const index = inShots ? starts.findLastIndex((start) => start <= time) : opts.shots.length - 1;
    const shot = opts.shots[index]!;
    if (index !== current && current >= 0) keep.drawImage(s.output, 0, 0);
    const cutAt = current;
    current = index;
    const since = time - starts[index]!;
    // Under the closing card the last shot holds its final view while the card fades in, and is not drawn once covered.
    if (time < shotsEnd + FADE_SECONDS) {
      tour.capture.shot(shot.shot, inShots ? since / shot.seconds : 1, dt);
      ctx.drawImage(source, 0, 0, width, height);
    }
    if (index > 0 && since < CUT_SECONDS && cutAt >= 0) {
      ctx.globalAlpha = 1 - since / CUT_SECONDS;
      ctx.drawImage(previous, 0, 0);
      ctx.globalAlpha = 1;
    }

    if (shot.kind === 'title') headline(since);
    else if (shot.kind === 'room' && shot.label) s.caption(shot.label, Math.min(1, since / 0.4));
    else if (shot.kind === 'facts') facts(since);
    if (shot.kind !== 'title') brandChip();
    s.notice();

    const closing = time - shotsEnd;
    if (closing >= 0) {
      closingCard(Math.min(1, closing / FADE_SECONDS), closing);
      s.notice();
    }

    await s.encode(i);
    window.recordProgress = i / frames;
  }
  const bytes = await s.finish();
  segments.push({ from: shotsEnd, to: total, kind: 'closing' });
  return { seconds: total, frames, bytes, segments };
};
