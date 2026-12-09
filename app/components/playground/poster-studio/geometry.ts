// Stroke geometry: from the points a pointer left to what the GPU draws.
//
// Poster space: x runs 0–1 across the poster's width; y is measured from
// the poster's middle, in the same units, so a stroke keeps its place in
// the middle when the format changes and only the edges crop. Everything
// here is in poster space; the renderer maps it to pixels.

import { hashUnit } from "./noise";
import {
  RIBBON_BAND,
  type Brush,
  type RibbonBrush,
  type StampBrush,
} from "./brushes";

/** A point a pointer passed through, with its pressure (0–1). */
export interface InputPoint {
  x: number;
  y: number;
  p: number;
}

/** A point on the smoothed path, with its distance along it. */
export interface Sample extends InputPoint {
  s: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** What one stroke draws: vertex data, ready to upload. */
export interface Geometry {
  kind: "ribbon" | "stamp";
  /**
   * Ribbon: a triangle strip, x y u v alpha per vertex. Stamp: one
   * instance per stamp, x y size angle alpha.
   */
  data: Float32Array;
  count: number;
  bounds: Bounds;
}

export const FLOATS_PER_VERTEX = 5;

// The smoothed path is sampled at least this finely, in poster widths:
// about a pixel and a half on a large screen, so curves stay round.
const SAMPLE_STEP = 0.0015;
// No stroke lays more stamps than this; past it the spacing opens up.
const MAX_STAMPS = 20000;

const catmullRom = (a: number, b: number, c: number, d: number, t: number) =>
  0.5 *
  (2 * b +
    (c - a) * t +
    (2 * a - 5 * b + 4 * c - d) * t * t +
    (3 * b - a - 3 * c + d) * t * t * t);

/**
 * The points smoothed into a Catmull-Rom curve through each of them, then
 * sampled every SAMPLE_STEP along it, each sample with its arc length.
 */
export function samplePath(points: InputPoint[]): Sample[] {
  if (!points.length) return [];
  const samples: Sample[] = [{ ...points[0], s: 0 }];
  const last = points.length - 1;
  for (let i = 0; i < last; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(last, i + 2)];
    const length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = Math.max(1, Math.ceil(length / SAMPLE_STEP));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const x = catmullRom(p0.x, p1.x, p2.x, p3.x, t);
      const y = catmullRom(p0.y, p1.y, p2.y, p3.y, t);
      const previous = samples[samples.length - 1];
      const distance = Math.hypot(x - previous.x, y - previous.y);
      if (distance === 0) continue;
      samples.push({ x, y, p: p1.p + (p2.p - p1.p) * t, s: previous.s + distance });
    }
  }
  return samples;
}

const emptyBounds = (): Bounds => ({
  minX: Infinity,
  minY: Infinity,
  maxX: -Infinity,
  maxY: -Infinity,
});

function grow(bounds: Bounds, x: number, y: number, reach: number) {
  bounds.minX = Math.min(bounds.minX, x - reach);
  bounds.minY = Math.min(bounds.minY, y - reach);
  bounds.maxX = Math.max(bounds.maxX, x + reach);
  bounds.maxY = Math.max(bounds.maxY, y + reach);
}

/** Pressure through a brush's dynamics: 1 - amount at no pressure, 1 at full. */
const dynamic = (amount: number, pressure: number) =>
  1 - amount + amount * pressure;

/** Stamps every `spacing` along the path, each turned, scattered and sized. */
function stampGeometry(
  samples: Sample[],
  brush: StampBrush,
  width: number,
  seed: number,
): Geometry {
  const total = samples[samples.length - 1].s;
  const spacing = Math.max(width * brush.spacing, total / MAX_STAMPS);
  const count = Math.floor(total / spacing) + 1;
  const data = new Float32Array(count * FLOATS_PER_VERTEX);
  const bounds = emptyBounds();
  let index = 0;
  for (let stamp = 0; stamp < count; stamp++) {
    const s = stamp * spacing;
    while (index < samples.length - 2 && samples[index + 1].s < s) index++;
    const a = samples[index];
    const b = samples[Math.min(index + 1, samples.length - 1)];
    const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
    const pressure = a.p + (b.p - a.p) * t;
    const heading = Math.atan2(b.y - a.y, b.x - a.x);

    // Four draws per stamp from the stroke's seed: size, turn, scatter.
    const r = (salt: number) => hashUnit(seed, stamp * 4 + salt);
    const size =
      width *
      dynamic(brush.dynamics.size, pressure) *
      (1 + (r(0) - 0.5) * 2 * brush.jitter);
    const angle =
      brush.angle === "follow"
        ? heading
        : brush.angle === "random"
          ? r(1) * Math.PI * 2
          : brush.angle;
    const reach = Math.sqrt(r(2)) * brush.scatter * width;
    const turn = r(3) * Math.PI * 2;
    const x = a.x + (b.x - a.x) * t + Math.cos(turn) * reach;
    const y = a.y + (b.y - a.y) * t + Math.sin(turn) * reach;

    data.set(
      [x, y, size, angle, brush.flow * dynamic(brush.dynamics.opacity, pressure)],
      stamp * FLOATS_PER_VERTEX,
    );
    // A turned square tip reaches out half its diagonal.
    grow(bounds, x, y, size * Math.SQRT1_2);
  }
  return { kind: "stamp", data, count, bounds };
}

/** A strip along the path, as wide as pressure and the end tapers allow. */
function ribbonGeometry(
  samples: Sample[],
  brush: RibbonBrush,
  width: number,
): Geometry | null {
  const total = samples[samples.length - 1].s;
  if (samples.length < 2 || total === 0) return null;
  // The texture's band is narrower than the strip; widen the strip so the
  // band is as wide as the brush.
  const half = width / 2 / RIBBON_BAND;
  const taper = brush.taper * width;
  const data = new Float32Array(samples.length * 2 * FLOATS_PER_VERTEX);
  const bounds = emptyBounds();
  let normalX = 0;
  let normalY = 1;
  samples.forEach((sample, i) => {
    const before = samples[Math.max(0, i - 1)];
    const after = samples[Math.min(samples.length - 1, i + 1)];
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      normalX = -dy / length;
      normalY = dx / length;
    }
    const end = Math.min(sample.s, total - sample.s);
    const tapering = taper > 0 ? Math.min(1, end / taper) : 1;
    const reach =
      half *
      dynamic(brush.dynamics.size, sample.p) *
      Math.sin((tapering * Math.PI) / 2);
    const u =
      brush.uv === "stretch" ? sample.s / total : sample.s / (width * brush.tile!);
    const alpha = dynamic(brush.dynamics.opacity, sample.p);
    const offset = i * 2 * FLOATS_PER_VERTEX;
    data.set(
      [
        sample.x + normalX * reach,
        sample.y + normalY * reach,
        u,
        0,
        alpha,
        sample.x - normalX * reach,
        sample.y - normalY * reach,
        u,
        1,
        alpha,
      ],
      offset,
    );
    grow(bounds, sample.x, sample.y, reach);
  });
  return { kind: "ribbon", data, count: samples.length * 2, bounds };
}

/**
 * Everything one stroke needs drawn, `width` wide in poster widths, or null
 * if it draws nothing (a ribbon needs some length to lay its strip on).
 */
export function strokeGeometry(
  samples: Sample[],
  brush: Brush,
  width: number,
  seed: number,
): Geometry | null {
  if (!samples.length) return null;
  return brush.kind === "ribbon"
    ? ribbonGeometry(samples, brush, width)
    : stampGeometry(samples, brush, width, seed);
}

/** A finished stroke's sampled path and the box round its centre line. */
export interface StrokePath {
  samples: Sample[];
  bounds: Bounds;
}

const paths = new WeakMap<InputPoint[], StrokePath>();

/**
 * A finished stroke's path, sampled once: its points never change after it
 * is drawn, and an edit keeps the same points array.
 */
export function strokePath(points: InputPoint[]): StrokePath {
  let path = paths.get(points);
  if (!path) {
    const samples = samplePath(points);
    const bounds = emptyBounds();
    for (const sample of samples) grow(bounds, sample.x, sample.y, 0);
    path = { samples, bounds };
    paths.set(points, path);
  }
  return path;
}

/** How far a point is from the path, at its nearest. */
export function distanceToPath(samples: Sample[], x: number, y: number) {
  if (samples.length === 1) return Math.hypot(x - samples[0].x, y - samples[0].y);
  let nearest = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.min(
      1,
      Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)),
    );
    nearest = Math.min(nearest, Math.hypot(x - a.x - dx * t, y - a.y - dy * t));
  }
  return nearest;
}

export const inBounds = (bounds: Bounds, x: number, y: number, slack: number) =>
  x >= bounds.minX - slack &&
  x <= bounds.maxX + slack &&
  y >= bounds.minY - slack &&
  y <= bounds.maxY + slack;
