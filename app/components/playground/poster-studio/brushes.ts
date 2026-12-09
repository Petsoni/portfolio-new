// The brush library. Two families:
//
// - Ribbon brushes lay one long texture along the stroke as a strip of
//   triangles. "Stretch" ribbons spread the texture over the stroke's whole
//   length, so it re-stretches as the stroke grows; tiled ones repeat it.
// - Stamp brushes press a small tip texture down at even steps along the
//   path, each stamp turned, scattered and sized by the brush.
//
// Every texture is drawn here, in code, from a fixed seed: nothing to
// download, and the same pixels on every visit.

import { hash2, hashUnit, noise1, noise2, random } from "./noise";

export type BrushId =
  | "strands"
  | "twin"
  | "dry"
  | "grit"
  | "ink"
  | "chisel"
  | "chalk"
  | "spray";

/** How far pressure (or, with a mouse, slowness) moves size and opacity. */
interface Dynamics {
  size: number;
  opacity: number;
}

interface BrushBase {
  id: BrushId;
  name: string;
  /** The brush's width for a given Size, against the Ink brush's. */
  scale: number;
  dynamics: Dynamics;
  /** Draws the texture: white, with coverage in alpha. */
  paint: (canvas: HTMLCanvasElement) => void;
}

export interface RibbonBrush extends BrushBase {
  kind: "ribbon";
  /** Stretched over the whole stroke, or repeated every `tile` widths. */
  uv: "stretch" | "tile";
  tile?: number;
  /** The strip narrows to a point over this many widths at each end. */
  taper: number;
}

export interface StampBrush extends BrushBase {
  kind: "stamp";
  /** Distance between stamps, in widths. */
  spacing: number;
  /** Each stamp's opacity before pressure. */
  flow: number;
  /** Stamps turn with the path, at random, or stay at a fixed angle. */
  angle: "follow" | "random" | number;
  /** How far, in widths, a stamp may land off the path. */
  scatter: number;
  /** How much each stamp's size may vary, as a share of it. */
  jitter: number;
  /**
   * "max" keeps a stroke even where its stamps overlap (ink, markers);
   * "over" lets them build up (chalk, spray).
   */
  build: "max" | "over";
}

export type Brush = RibbonBrush | StampBrush;

// Texture sizes, in pixels. A ribbon's texture runs along the stroke, so it
// is long; a few rows of air above and below the band let the GPU filter
// the strip's edges smooth.
export const RIBBON_TEXTURE = { width: 1024, height: 128, pad: 8 };
export const STAMP_TEXTURE = 128;

/** The share of a ribbon texture's height its band fills. */
export const RIBBON_BAND =
  (RIBBON_TEXTURE.height - 2 * RIBBON_TEXTURE.pad) / RIBBON_TEXTURE.height;

const TAU = Math.PI * 2;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** Fills a canvas pixel by pixel: `alpha(x, y)` in [0, 1], white ink. */
function paintPixels(
  canvas: HTMLCanvasElement,
  alpha: (x: number, y: number) => number,
) {
  const context = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const image = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      image.data[index] = 255;
      image.data[index + 1] = 255;
      image.data[index + 2] = 255;
      image.data[index + 3] = Math.round(clamp01(alpha(x, y)) * 255);
    }
  }
  context.putImageData(image, 0, 0);
}

/** A ribbon row's place across the band, -1 to 1, or null in the air. */
function across(y: number): number | null {
  const { height, pad } = RIBBON_TEXTURE;
  const v = (y + 0.5 - pad) / (height - 2 * pad);
  return v < 0 || v > 1 ? null : v * 2 - 1;
}

/** 0 at both ends of a stretched texture, 1 between, over `edge` of it. */
const ends = (u: number, edge: number) =>
  smoothstep(0, edge, u) * smoothstep(1, 1 - edge, u);

// --- Ribbon textures. ------------------------------------------------------

/** Seven fine strands that wander apart and gather at the ends. */
function paintStrands(canvas: HTMLCanvasElement) {
  const { width, height, pad } = RIBBON_TEXTURE;
  const context = canvas.getContext("2d")!;
  const next = random(11);
  const STRANDS = 7;
  const STEP = 3;
  context.strokeStyle = "#fff";
  context.lineCap = "round";
  for (let strand = 0; strand < STRANDS; strand++) {
    const base = (strand / (STRANDS - 1)) * 2 - 1;
    const frequency = 0.6 + next() * 1.4;
    const phase = next();
    const amplitude = 0.15 + next() * 0.2;
    const thickness = 5 + next() * 9;
    const start = next() * 0.1;
    const end = 1 - next() * 0.1;
    let previous: [number, number] | null = null;
    for (let x = start * width; x <= end * width; x += STEP) {
      const u = x / width;
      const envelope = Math.sin((Math.PI * (u - start)) / (end - start)) ** 0.5;
      const c =
        (base * 0.65 + amplitude * Math.sin(TAU * (frequency * u + phase))) *
        envelope;
      const y = pad + (c * 0.5 + 0.5) * (height - 2 * pad);
      if (previous) {
        context.lineWidth =
          thickness *
          (0.35 + 0.65 * envelope) *
          (0.75 + 0.5 * noise1(strand + 1, u * 20));
        context.beginPath();
        context.moveTo(...previous);
        context.lineTo(x, y);
        context.stroke();
      }
      previous = [x, y];
    }
  }
}

/** A broad band and a narrow one beside it, both a little unsteady. */
function paintTwin(canvas: HTMLCanvasElement) {
  const bands = [
    { center: -0.42, half: 0.42, from: 0, to: 1, seed: 21 },
    { center: 0.58, half: 0.2, from: 0.05, to: 0.93, seed: 22 },
  ];
  paintPixels(canvas, (x, y) => {
    const c = across(y);
    if (c === null) return 0;
    const u = x / RIBBON_TEXTURE.width;
    let alpha = 0;
    for (const band of bands) {
      const t = (u - band.from) / (band.to - band.from);
      if (t <= 0 || t >= 1) continue;
      const center = band.center + 0.08 * (noise1(band.seed, u * 5) - 0.5);
      const half =
        band.half *
        ends(t, 0.08) ** 0.4 *
        (0.9 + 0.2 * noise1(band.seed + 9, u * 11));
      const edge = half - Math.abs(c - center) + 0.03 * hash2(band.seed, x, y);
      alpha = Math.max(alpha, clamp01(edge * 24));
    }
    return alpha;
  });
}

/**
 * A dry brush: bristles that skip, more at the edges. Tiled along the
 * stroke, mirrored at each repeat, so the ends meet without a seam.
 */
function paintDry(canvas: HTMLCanvasElement) {
  const BRISTLES = 40;
  paintPixels(canvas, (x, y) => {
    const c = across(y);
    if (c === null) return 0;
    const u = x / RIBBON_TEXTURE.width;
    const wobble = noise1(31, u * 9);
    const half = 0.82 + 0.18 * (wobble - 0.5) * 2;
    const depth = half - Math.abs(c);
    if (depth <= 0) return 0;
    const bristle = Math.floor((c * 0.5 + 0.5) * BRISTLES);
    const rate = 4 + Math.round(hashUnit(32, bristle) * 14);
    const streak = noise1(33 + bristle * 31, u * rate);
    const dryness = 0.3 + 0.35 * c * c;
    if (streak < dryness) return 0;
    return Math.min(1, depth * 14) * (0.7 + 0.3 * hash2(34, x, y));
  });
}

/** A solid band with eroded, gritty edges and a few pits. Tiled like Dry. */
function paintGrit(canvas: HTMLCanvasElement) {
  paintPixels(canvas, (x, y) => {
    const c = across(y);
    if (c === null) return 0;
    const u = x / RIBBON_TEXTURE.width;
    const half = 0.78 + 0.1 * noise1(41, u * 6);
    const erosion =
      (noise2(42, x * 0.12, y * 0.12) - 0.5) * 0.35 +
      (hash2(43, x, y) - 0.5) * 0.12;
    const depth = half - Math.abs(c) + erosion;
    if (depth <= 0) {
      // Specks flicked just past the edge.
      return Math.abs(c) < half + 0.25 && hash2(44, x, y) > 0.985 ? 1 : 0;
    }
    const pit = noise2(45, x * 0.25, y * 0.25) > 0.8 ? 0.25 : 1;
    return clamp01(depth * 10) * pit;
  });
}

// --- Stamp tips. -----------------------------------------------------------

const TIP_CENTER = STAMP_TEXTURE / 2;
// The tip's radius, a few pixels inside the texture so its edge filters.
const TIP_RADIUS = STAMP_TEXTURE / 2 - 4;

function paintInk(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.beginPath();
  context.arc(TIP_CENTER, TIP_CENTER, TIP_RADIUS, 0, TAU);
  context.fill();
}

/** A flat nib: a thin ellipse, held at one angle by the brush. */
function paintChisel(canvas: HTMLCanvasElement) {
  const NIB_THICKNESS = 0.22;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.beginPath();
  context.ellipse(
    TIP_CENTER,
    TIP_CENTER,
    TIP_RADIUS,
    TIP_RADIUS * NIB_THICKNESS,
    0,
    0,
    TAU,
  );
  context.fill();
}

// Chalk's rim has this many bumps round it, the noise looping so it closes.
const RIM_BUMPS = 9;

/** A ragged disc of grain, as chalk leaves on rough paper. */
function paintChalk(canvas: HTMLCanvasElement) {
  paintPixels(canvas, (x, y) => {
    const dx = (x + 0.5 - TIP_CENTER) / TIP_RADIUS;
    const dy = (y + 0.5 - TIP_CENTER) / TIP_RADIUS;
    const r = Math.hypot(dx, dy);
    const turn = (Math.atan2(dy, dx) / TAU + 0.5) * RIM_BUMPS;
    const edge = 0.82 + 0.18 * noise1(51, turn, RIM_BUMPS);
    if (r > edge) return 0;
    const grain =
      noise2(52, x * 0.18, y * 0.18) * 0.6 + hash2(53, x, y) * 0.4;
    return grain > 0.42 ? Math.min(1, (edge - r) * 12) : 0;
  });
}

/** A cloud of fine droplets, densest in the middle. */
function paintSpray(canvas: HTMLCanvasElement) {
  const DROPS = 140;
  const SPREAD = 0.38;
  const context = canvas.getContext("2d")!;
  const next = random(61);
  context.fillStyle = "#fff";
  for (let drop = 0; drop < DROPS; drop++) {
    // Box–Muller: a normal spread round the centre.
    const radius = Math.min(
      1,
      Math.abs(Math.sqrt(-2 * Math.log(1 - next())) * SPREAD),
    );
    const turn = next() * TAU;
    context.globalAlpha = 0.5 + next() * 0.5;
    context.beginPath();
    context.arc(
      TIP_CENTER + Math.cos(turn) * radius * TIP_RADIUS,
      TIP_CENTER + Math.sin(turn) * radius * TIP_RADIUS,
      1 + next() * 2.2,
      0,
      TAU,
    );
    context.fill();
  }
}

// --- The library. ----------------------------------------------------------

export const BRUSHES: Brush[] = [
  {
    id: "strands",
    name: "Strands",
    kind: "ribbon",
    uv: "stretch",
    taper: 0.5,
    scale: 2.4,
    dynamics: { size: 0.6, opacity: 0.1 },
    paint: paintStrands,
  },
  {
    id: "twin",
    name: "Twin line",
    kind: "ribbon",
    uv: "stretch",
    taper: 0.5,
    scale: 1.8,
    dynamics: { size: 0.5, opacity: 0 },
    paint: paintTwin,
  },
  {
    id: "dry",
    name: "Dry streak",
    kind: "ribbon",
    uv: "tile",
    tile: 5,
    taper: 2,
    scale: 2,
    dynamics: { size: 0.5, opacity: 0.3 },
    paint: paintDry,
  },
  {
    id: "grit",
    name: "Grit",
    kind: "ribbon",
    uv: "tile",
    tile: 4,
    taper: 1.5,
    scale: 1.6,
    dynamics: { size: 0.6, opacity: 0 },
    paint: paintGrit,
  },
  {
    id: "ink",
    name: "Ink",
    kind: "stamp",
    spacing: 0.06,
    flow: 1,
    angle: "follow",
    scatter: 0,
    jitter: 0,
    build: "max",
    scale: 1,
    dynamics: { size: 0.85, opacity: 0 },
    paint: paintInk,
  },
  {
    id: "chisel",
    name: "Chisel",
    kind: "stamp",
    spacing: 0.03,
    flow: 1,
    // About -34°: thick strokes run up to the right, thin ones across.
    angle: -0.6,
    scatter: 0,
    jitter: 0,
    build: "max",
    scale: 1.4,
    dynamics: { size: 0.5, opacity: 0 },
    paint: paintChisel,
  },
  {
    id: "chalk",
    name: "Chalk",
    kind: "stamp",
    spacing: 0.18,
    flow: 0.55,
    angle: "random",
    scatter: 0.06,
    jitter: 0.15,
    build: "over",
    scale: 1.3,
    dynamics: { size: 0.4, opacity: 0.6 },
    paint: paintChalk,
  },
  {
    id: "spray",
    name: "Spray",
    kind: "stamp",
    spacing: 0.22,
    flow: 0.8,
    angle: "random",
    scatter: 0.15,
    jitter: 0.25,
    build: "over",
    scale: 2.2,
    dynamics: { size: 0.2, opacity: 0.4 },
    paint: paintSpray,
  },
];

export const brushById = (id: BrushId) =>
  BRUSHES.find((brush) => brush.id === id)!;

/** Draws a brush's texture onto a fresh canvas of the right size. */
export function brushTexture(brush: Brush): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  if (brush.kind === "ribbon") {
    canvas.width = RIBBON_TEXTURE.width;
    canvas.height = RIBBON_TEXTURE.height;
  } else {
    canvas.width = STAMP_TEXTURE;
    canvas.height = STAMP_TEXTURE;
  }
  brush.paint(canvas);
  return canvas;
}

// Size: the slider's 0–100 maps onto a width between these, as a share of
// the poster's width, on a curve, so each step looks like the same change
// whether the brush is fine or broad.
const WIDTH_MIN = 0.003;
const WIDTH_MAX = 0.12;

/** A stroke's base width, as a share of the poster's width. */
export const strokeWidth = (brush: Brush, size: number) =>
  WIDTH_MIN * (WIDTH_MAX / WIDTH_MIN) ** (size / 100) * brush.scale;
