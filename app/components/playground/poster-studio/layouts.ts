// Starting points: ready-made layouts of shapes, a random one, and a remix
// of whatever is on the poster. Each takes the palette, so it draws in the
// swatch tokens, and the poster's ratio, so it fits every format: a layout
// places its shapes by their share of the poster's height.

import type { BlendMode } from "./blend";
import type { Item, Poster, ShapeItem } from "./model";
import { newSeed, random } from "./noise";
import {
  PAINTS,
  PAPERS,
  luminance,
  type PaintId,
  type Palette,
  type PaperId,
} from "./palette";
import { SHAPES, type ShapeKind } from "./shapes";

interface LayoutShape {
  shape: ShapeKind;
  /** The centre: across the width, 0–1, and down the height, 0–1. */
  x: number;
  down: number;
  /** The box, in poster widths. */
  w: number;
  h: number;
  /** Degrees, clockwise. */
  angle?: number;
  paint: PaintId;
  mode: BlendMode;
}

export interface Layout {
  id: string;
  name: string;
  paper: PaperId;
  shapes: LayoutShape[];
}

export const LAYOUTS: Layout[] = [
  {
    id: "eclipse",
    name: "Eclipse",
    paper: "cream",
    shapes: [
      { shape: "circle", x: 0.42, down: 0.4, w: 0.7, h: 0.7, paint: "ember", mode: "multiply" },
      { shape: "circle", x: 0.62, down: 0.5, w: 0.55, h: 0.55, paint: "blue", mode: "multiply" },
      { shape: "circle", x: 0.28, down: 0.78, w: 0.18, h: 0.18, paint: "yellow", mode: "difference" },
    ],
  },
  {
    id: "bauhaus",
    name: "Bauhaus",
    paper: "cream",
    shapes: [
      { shape: "square", x: 0.34, down: 0.3, w: 0.45, h: 0.45, paint: "red", mode: "multiply" },
      { shape: "circle", x: 0.6, down: 0.45, w: 0.5, h: 0.5, paint: "blue", mode: "multiply" },
      { shape: "triangle", x: 0.45, down: 0.72, w: 0.55, h: 0.45, paint: "yellow", mode: "multiply" },
      { shape: "cross", x: 0.82, down: 0.86, w: 0.12, h: 0.12, paint: "ink", mode: "normal" },
    ],
  },
  {
    id: "sunset",
    name: "Sunset",
    paper: "ink",
    shapes: [
      { shape: "half", x: 0.5, down: 0.6, w: 0.9, h: 0.45, paint: "ember", mode: "screen" },
      { shape: "half", x: 0.5, down: 0.6, w: 0.56, h: 0.28, paint: "yellow", mode: "screen" },
      { shape: "square", x: 0.5, down: 0.7, w: 1, h: 0.02, paint: "chalk", mode: "difference" },
      { shape: "square", x: 0.5, down: 0.76, w: 1, h: 0.02, paint: "chalk", mode: "difference" },
      { shape: "square", x: 0.5, down: 0.82, w: 1, h: 0.02, paint: "chalk", mode: "difference" },
    ],
  },
  {
    id: "rings",
    name: "Rings",
    paper: "ink",
    shapes: [
      { shape: "ring", x: 0.4, down: 0.38, w: 0.55, h: 0.55, paint: "chalk", mode: "difference" },
      { shape: "ring", x: 0.6, down: 0.5, w: 0.55, h: 0.55, paint: "yellow", mode: "difference" },
      { shape: "ring", x: 0.5, down: 0.66, w: 0.4, h: 0.4, paint: "pink", mode: "screen" },
    ],
  },
  {
    id: "grid",
    name: "Grid",
    paper: "lemon",
    shapes: [0.3, 0.5, 0.7].flatMap((down, row) =>
      [0.22, 0.5, 0.78].map((x, column): LayoutShape => {
        const middle = row === 1 && column === 1;
        return {
          shape: (row + column) % 2 ? "circle" : "square",
          x,
          down,
          w: 0.22,
          h: 0.22,
          paint: middle ? "pink" : (row + column) % 2 ? "blue" : "ink",
          mode: middle ? "difference" : "multiply",
        };
      }),
    ),
  },
  {
    id: "signal",
    name: "Signal",
    paper: "newsprint",
    shapes: [
      { shape: "cross", x: 0.5, down: 0.45, w: 0.75, h: 0.75, paint: "red", mode: "multiply" },
      { shape: "circle", x: 0.5, down: 0.45, w: 0.4, h: 0.4, paint: "blue", mode: "multiply" },
      { shape: "triangle", x: 0.78, down: 0.82, w: 0.2, h: 0.18, angle: 15, paint: "ink", mode: "difference" },
    ],
  },
  {
    id: "stack",
    name: "Stack",
    paper: "cobalt",
    shapes: [
      { shape: "half", x: 0.5, down: 0.32, w: 0.7, h: 0.3, paint: "chalk", mode: "screen" },
      { shape: "half", x: 0.5, down: 0.52, w: 0.7, h: 0.3, paint: "yellow", mode: "overlay" },
      { shape: "half", x: 0.5, down: 0.72, w: 0.7, h: 0.3, paint: "pink", mode: "hard-light" },
    ],
  },
  {
    id: "tilt",
    name: "Tilt",
    paper: "ember",
    shapes: [
      { shape: "square", x: 0.5, down: 0.45, w: 0.5, h: 0.9, angle: 20, paint: "ink", mode: "multiply" },
      { shape: "circle", x: 0.56, down: 0.38, w: 0.45, h: 0.45, paint: "chalk", mode: "difference" },
      { shape: "ring", x: 0.34, down: 0.76, w: 0.3, h: 0.3, paint: "yellow", mode: "screen" },
    ],
  },
];

const DEGREE = Math.PI / 180;

/** A layout's shapes, placed on a poster `ratio` tall. */
export function layoutItems(
  layout: Layout,
  palette: Palette,
  ratio: number,
  nextId: () => number,
): { paper: string; items: Item[] } {
  return {
    paper: palette.papers[layout.paper],
    items: layout.shapes.map(
      (shape): ShapeItem => ({
        type: "shape",
        id: nextId(),
        shape: shape.shape,
        x: shape.x,
        y: (shape.down - 0.5) * ratio,
        w: shape.w,
        h: shape.h,
        angle: (shape.angle ?? 0) * DEGREE,
        color: palette.paints[shape.paint],
        opacity: 1,
        mode: shape.mode,
      }),
    ),
  };
}

// --- Random picks. -----------------------------------------------------------

// Modes that read well on light paper (they darken or cut through it) and
// on dark paper (they light it up). Over a photo, any of them.
const LIGHT_PAPER_MODES: BlendMode[] = [
  "normal",
  "multiply",
  "darken",
  "color-burn",
  "overlay",
  "hard-light",
  "difference",
];
const DARK_PAPER_MODES: BlendMode[] = [
  "normal",
  "screen",
  "lighten",
  "color-dodge",
  "overlay",
  "soft-light",
  "difference",
  "exclusion",
];
// A paper darker than mid-gray counts as dark.
const DARK_PAPER = 0.5;
// An ink picked at random is at least this far from the paper in luminance.
const INK_CONTRAST = 0.15;

/** A seeded picker, a paper other than `current`, and what suits it. */
function picks(palette: Palette, current: string | null, hasImage: boolean) {
  const next = random(newSeed());
  const pick = <T,>(items: readonly T[]) =>
    items[Math.floor(next() * items.length)];
  const paper = pick(
    PAPERS.map((entry) => palette.papers[entry.id]).filter(
      (entry) => entry !== current,
    ),
  );
  const modes = hasImage
    ? [...new Set([...LIGHT_PAPER_MODES, ...DARK_PAPER_MODES])]
    : luminance(paper) < DARK_PAPER
      ? DARK_PAPER_MODES
      : LIGHT_PAPER_MODES;
  const allInks = PAINTS.map((entry) => palette.paints[entry.id]);
  const contrasting = allInks.filter(
    (ink) => Math.abs(luminance(ink) - luminance(paper)) > INK_CONTRAST,
  );
  const inks = contrasting.length ? contrasting : allInks;
  return { next, pick, paper, modes, inks };
}

/** A new paper and, for every item, a new color and blend mode. */
export function remix(poster: Poster, palette: Palette) {
  const { pick, paper, modes, inks } = picks(
    palette,
    poster.paper,
    Boolean(poster.image),
  );
  return {
    paper,
    items: poster.items.map((item) => ({
      ...item,
      color: pick(inks),
      mode: pick(modes),
    })),
  };
}

// A random layout has this many shapes, give or take.
const RANDOM_SHAPES_MIN = 3;
const RANDOM_SHAPES_SPREAD = 4;
// Its shapes keep their centres this far in from the edges.
const RANDOM_INSET = 0.15;
// Turned shapes turn in steps of this many degrees.
const RANDOM_TURN_STEP = 15;

/** A few shapes thrown on a fresh paper, in colors and modes that suit it. */
export function randomLayout(
  palette: Palette,
  current: Poster,
  ratio: number,
  nextId: () => number,
): { paper: string; items: Item[] } {
  const { next, pick, paper, modes, inks } = picks(
    palette,
    current.paper,
    Boolean(current.image),
  );
  const count = RANDOM_SHAPES_MIN + Math.floor(next() * RANDOM_SHAPES_SPREAD);
  const within = () => RANDOM_INSET + next() * (1 - 2 * RANDOM_INSET);
  const items = Array.from({ length: count }, (): ShapeItem => {
    const shape = pick(SHAPES).value;
    const w = 0.2 + next() * 0.6;
    // Round shapes mostly stay round; boxes and arches take any height.
    const h =
      shape === "square"
        ? 0.05 + next() * 0.8
        : shape === "half" || shape === "triangle"
          ? w * (0.5 + next() * 0.5)
          : next() < 0.7
            ? w
            : w * (0.5 + next());
    const turned = next() < 0.4;
    return {
      type: "shape",
      id: nextId(),
      shape,
      x: within(),
      y: (within() - 0.5) * ratio,
      w,
      h,
      angle: turned ? Math.round(next() * 12) * RANDOM_TURN_STEP * DEGREE : 0,
      color: pick(inks),
      opacity: 1,
      mode: pick(modes),
    };
  });
  return { paper, items };
}
