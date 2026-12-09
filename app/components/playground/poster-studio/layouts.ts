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

// A random layout follows one plan, so it reads as designed rather than
// thrown: a grid; one large hero shape, a partner overlapping it (so the
// blend shows where they meet) and a few supporting shapes in cells of
// their own, spread over both halves; two or three inks, one blend mode,
// two shape kinds and one tilt for everything.
//
// The grid: this many columns, rows to match the poster's height, kept
// this far in from the edges (poster widths).
const GRID_COLUMNS = 3;
const GRID_MARGIN = 0.1;
// The hero is this wide, plus up to the spread (poster widths).
const HERO_SIZE = 0.45;
const HERO_SPREAD = 0.25;
// The partner is this share of the hero's size, plus up to the spread, its
// centre this share of the hero's size off the hero's, towards a corner.
const PARTNER_SIZE = 0.45;
const PARTNER_SPREAD = 0.2;
const PARTNER_OFFSET = 0.4;
// Between one and three supporting shapes, each filling this share of its
// cell, plus up to the spread; a little less when tilted, so turned
// neighbours never touch.
const SUPPORT_MIN = 1;
const SUPPORT_SPREAD = 3;
const SUPPORT_FILL = 0.6;
const SUPPORT_FILL_SPREAD = 0.3;
const TILTED_FILL = 0.8;
// The tilts a layout may take, in degrees; upright is the likeliest.
const TILTS = [0, 0, 0, 15, -15, 45];
// A rectangle is square, or a bar this much shorter than it is wide.
const BAR = 0.3;
// Supporting shapes come in this many inks at most, besides the hero's.
const SUPPORT_INKS = 2;

/** How tall a shape is for its width: its natural proportion. */
function heightFor(shape: ShapeKind, width: number, bar: boolean) {
  switch (shape) {
    case "half":
      return width / 2;
    case "triangle":
      return (width * Math.sqrt(3)) / 2;
    case "square":
      return bar ? width * BAR : width;
    default:
      return width;
  }
}

/** A designed-looking layout, made up at random. */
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
  const shuffle = <T,>(items: readonly T[]) => {
    const order = [...items];
    for (let index = order.length - 1; index > 0; index--) {
      const swap = Math.floor(next() * (index + 1));
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    return order;
  };

  // The plan: what every shape in this layout shares.
  const [heroInk, ...rest] = shuffle(inks);
  const supportInks = rest.length ? rest.slice(0, SUPPORT_INKS) : [heroInk];
  const kinds = shuffle(SHAPES.map((entry) => entry.value)).slice(0, 2);
  const mode = pick(modes);
  const tilt = pick(TILTS) * DEGREE;
  const bar = next() < 0.5;

  // The grid's cells, and where their centres fall.
  const rows = Math.max(2, Math.round(GRID_COLUMNS * ratio));
  const cellW = (1 - 2 * GRID_MARGIN) / GRID_COLUMNS;
  const cellH = (ratio - 2 * GRID_MARGIN) / rows;
  const cellCentre = (column: number, row: number): [number, number] => [
    GRID_MARGIN + (column + 0.5) * cellW,
    -ratio / 2 + GRID_MARGIN + (row + 0.5) * cellH,
  ];

  const shape = (
    kind: ShapeKind,
    [x, y]: [number, number],
    w: number,
    color: string,
    blend: BlendMode,
  ): ShapeItem => ({
    type: "shape",
    id: nextId(),
    shape: kind,
    x,
    y,
    w,
    h: heightFor(kind, w, bar),
    angle: tilt,
    color,
    opacity: 1,
    mode: blend,
  });

  // The hero sits on a grid line near the middle, in the plain mode; the
  // supporting shapes blend over it, so the mode shows where they meet.
  const heroColumn = 1 + Math.floor(next() * (GRID_COLUMNS - 1));
  const heroRow = 1 + Math.floor(next() * (rows - 1));
  const hero = shape(
    kinds[0],
    [GRID_MARGIN + heroColumn * cellW, -ratio / 2 + GRID_MARGIN + heroRow * cellH],
    HERO_SIZE + next() * HERO_SPREAD,
    heroInk,
    "normal",
  );

  // The partner overlaps a corner of the hero, kept on the poster.
  const towards = () => (next() < 0.5 ? -1 : 1);
  const inside = (value: number, edge: number) =>
    Math.min(edge - GRID_MARGIN, Math.max(GRID_MARGIN - edge, value));
  const partner = shape(
    pick(kinds),
    [
      0.5 + inside(hero.x + towards() * hero.w * PARTNER_OFFSET - 0.5, 0.5),
      inside(hero.y + towards() * hero.h * PARTNER_OFFSET, ratio / 2),
    ],
    hero.w * (PARTNER_SIZE + next() * PARTNER_SPREAD),
    supportInks[0],
    mode,
  );

  // The rest take cells of their own, alternating between the poster's
  // halves, starting with the half the hero isn't in, so it balances.
  const cells = Array.from({ length: GRID_COLUMNS * rows }, (_, index) => [
    index % GRID_COLUMNS,
    Math.floor(index / GRID_COLUMNS),
  ]);
  const upper = shuffle(cells.filter(([, row]) => row < rows / 2));
  const lower = shuffle(cells.filter(([, row]) => row >= rows / 2));
  const [first, second] = hero.y < 0 ? [lower, upper] : [upper, lower];
  const order = first.flatMap((cell, index) =>
    second[index] ? [cell, second[index]] : [cell],
  );
  const count = SUPPORT_MIN + Math.floor(next() * SUPPORT_SPREAD);
  const cell = Math.min(cellW, cellH);
  const supports = order.slice(0, count).map(([column, row], index) =>
    shape(
      pick(kinds),
      cellCentre(column, row),
      cell *
        (SUPPORT_FILL + next() * SUPPORT_FILL_SPREAD) *
        (tilt ? TILTED_FILL : 1),
      supportInks[(index + 1) % supportInks.length],
      mode,
    ),
  );

  return { paper, items: [hero, partner, ...supports] };
}
