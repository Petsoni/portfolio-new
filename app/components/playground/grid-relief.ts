// ---------------------------------------------------------------------------
// Relief: Grid Paint's picture as a small landscape. Each colour rises to
// its own height, every painted cell a block of its shape (hexagons make a
// hex map, squares voxels, diamonds isometric cubes, triangles crystal),
// on a board that tips back and turns. Pure math and canvas drawing, so the
// frame and the PNG draw the same scene.
//
// The scene is drawn back to front, block by block: on a board seen from
// above, a block can only hide blocks behind it, so the painter's order is
// the right one, and a wall is drawn only where it faces the viewer and
// rises above the block beside it.
// ---------------------------------------------------------------------------

import { FRAME, inFrame, type Cell, type Painting, type Point, type Tiling } from "./grid-geometry";

/** How the board is seen: turned about its centre, tipped and raised. */
export interface View {
  /** Radians, clockwise on screen. */
  turn: number;
  /** 0 is today's flat frame, 1 the full relief; a spring may overshoot. */
  relief: number;
}

// At full relief the board tips back this far from straight down, and
// shrinks to this share of the frame so a turned, raised board still fits.
const TILT = (55 * Math.PI) / 180;
const FIT = 0.68;
const CENTER = FRAME / 2;

export interface Projection {
  /** A point on the board, `z` above it, to the frame. */
  at: (point: Point, z: number) => Point;
  /** A point in the frame back onto the board, where it meets the ground. */
  ground: (point: Point) => Point;
  /** How near the viewer a point on the board is: larger is nearer. */
  depth: (point: Point) => number;
  /** Turned to the view: a side faces the viewer if its normal's y is > 0. */
  turned: (vector: Point) => Point;
}

/** The projection for a view, its tallest block `tallest` high. */
export function projectionOf({ turn, relief }: View, tallest: number): Projection {
  const r = Math.max(0, relief);
  const tilt = TILT * r;
  const scale = 1 - (1 - FIT) * Math.min(1, r);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const squash = Math.cos(tilt);
  const rise = Math.sin(tilt);
  // Centred with its blocks: the board sits half the tallest height low.
  const lift = (tallest * rise) / 2;
  const turned = ([x, y]: Point): Point => [x * cos - y * sin, x * sin + y * cos];
  return {
    at: ([x, y], z) => {
      const [tx, ty] = turned([x - CENTER, y - CENTER]);
      return [CENTER + scale * tx, CENTER + scale * (ty * squash - z * rise + lift)];
    },
    ground: ([sx, sy]) => {
      const tx = (sx - CENTER) / scale;
      const ty = ((sy - CENTER) / scale - lift) / squash;
      return [CENTER + tx * cos + ty * sin, CENTER - tx * sin + ty * cos];
    },
    depth: ([x, y]) => (x - CENTER) * sin + (y - CENTER) * cos,
    turned,
  };
}

// --- The board --------------------------------------------------------------

interface Side {
  from: Point;
  to: Point;
  /** Outward, unit length. */
  normal: Point;
  /** The cell across it, if the board has one. */
  neighbour: string | null;
}

interface Block {
  key: string;
  cell: Cell;
  sides: Side[];
}

const round = (value: number) => Math.round(value * 10) / 10;
const pointId = ([x, y]: Point) => `${round(x)},${round(y)}`;

const boards = new WeakMap<Tiling, Map<string, Block>>();

/**
 * The board's blocks: the cells whose centre is on the frame, whole. A
 * hex or triangle board keeps its ragged edge, like a game board.
 */
function boardOf(tiling: Tiling): Map<string, Block> {
  let board = boards.get(tiling);
  if (board) return board;
  const cells = tiling.cells.filter(({ center }) => inFrame(...center));
  const across = new Map<string, string[]>();
  for (const { key, points } of cells) {
    points.forEach((point, index) => {
      const id = [pointId(point), pointId(points[(index + 1) % points.length])].sort().join(" ");
      across.set(id, [...(across.get(id) ?? []), key]);
    });
  }
  board = new Map(
    cells.map((cell) => [
      cell.key,
      {
        key: cell.key,
        cell,
        sides: cell.points.map((from, index) => {
          const to = cell.points[(index + 1) % cell.points.length];
          const id = [pointId(from), pointId(to)].sort().join(" ");
          // Cells are listed clockwise on screen, so outward is to the left
          // of each side's direction.
          const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
          return {
            from,
            to,
            normal: [(to[1] - from[1]) / length, (from[0] - to[0]) / length] as Point,
            neighbour: across.get(id)?.find((key) => key !== cell.key) ?? null,
          };
        }),
      },
    ]),
  );
  boards.set(tiling, board);
  return board;
}

/** Whether the board has this cell: a cell cut off by the frame's edge doesn't. */
export const onBoard = (tiling: Tiling, key: string) => boardOf(tiling).has(key);

// --- Heights ----------------------------------------------------------------

/**
 * The top colour's height: as high as a coarse cell is wide, so at the
 * coarse grain its squares are cubes and finer grains stand as towers.
 */
export const TALLEST = FRAME / 8;

/**
 * Each colour's height: the colours in the picture, lowest first in
 * `order` (the swatches', then any custom colours), rising evenly to
 * TALLEST.
 */
export function colorHeights(painting: Painting, order: string[]): Map<string, number> {
  const used = [...new Set(Object.values(painting))];
  const rank = (color: string) => {
    const index = order.indexOf(color);
    return index < 0 ? order.length : index;
  };
  used.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
  return new Map(used.map((color, index) => [color, (TALLEST * (index + 1)) / used.length]));
}

// --- The scene --------------------------------------------------------------

export interface Piece {
  key: string;
  color: string;
  /** Walls first, then the top, all in frame units. */
  walls: { points: Point[]; light: number }[];
  top: Point[];
}

export interface Scene {
  projection: Projection;
  /** Back to front. */
  pieces: Piece[];
  /** The board's cell outlines, on the ground. */
  grid: Point[][];
  /** A cell's outline at the height it stands now, or on the ground. */
  outline: (key: string) => Point[] | null;
}

// Walls take the colour at this share, swung by up to LIGHT_SWING with how
// squarely they face the light, which comes from the left.
const LIGHT_BASE = 0.66;
const LIGHT_SWING = 0.16;
// A melted block's corner arcs, in this many straight steps each.
const ARC_STEPS = 6;

/**
 * A cell's footprint with its corners melted `reach` along its sides, as
 * points: the lone shape `meltedCell` draws, for walls to rise from.
 */
function footprint(cell: Cell, reach: number): Point[] {
  if (!reach) return cell.points;
  const points: Point[] = [];
  const count = cell.points.length;
  cell.points.forEach((vertex, index) => {
    const before = cell.points[(index + count - 1) % count];
    const after = cell.points[(index + 1) % count];
    const unit = ([x, y]: Point): Point => {
      const length = Math.hypot(x, y);
      return [x / length, y / length];
    };
    const a = unit([before[0] - vertex[0], before[1] - vertex[1]]);
    const b = unit([after[0] - vertex[0], after[1] - vertex[1]]);
    const angle = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    const bisector = unit([a[0] + b[0], a[1] + b[1]]);
    const distance = reach / Math.cos(angle / 2);
    const center: Point = [vertex[0] + bisector[0] * distance, vertex[1] + bisector[1] * distance];
    const start: Point = [vertex[0] + a[0] * reach - center[0], vertex[1] + a[1] * reach - center[1]];
    const end: Point = [vertex[0] + b[0] * reach - center[0], vertex[1] + b[1] * reach - center[1]];
    const from = Math.atan2(start[1], start[0]);
    let sweep = Math.atan2(end[1], end[0]) - from;
    if (sweep > Math.PI) sweep -= 2 * Math.PI;
    if (sweep < -Math.PI) sweep += 2 * Math.PI;
    const radius = Math.hypot(...start);
    for (let step = 0; step <= ARC_STEPS; step++) {
      const angleAt = from + (sweep * step) / ARC_STEPS;
      points.push([center[0] + radius * Math.cos(angleAt), center[1] + radius * Math.sin(angleAt)]);
    }
  });
  return points;
}

/**
 * The scene for a picture and a view. `heightOf` says how high a painted
 * cell stands now (its colour's height, partway while it rises), `melt`
 * softens each block's corners as it softens the flat cells.
 */
export function sceneOf(
  tiling: Tiling,
  painting: Painting,
  heightOf: (key: string) => number,
  melt: number,
  view: View,
  tallest: number,
): Scene {
  const board = boardOf(tiling);
  const projection = projectionOf(view, tallest);
  const { at, depth, turned } = projection;
  const reach = (melt * tiling.side) / 2;
  const project = (points: Point[], z: number) => points.map((point) => at(point, z));

  const pieces: (Piece & { depth: number; height: number })[] = [];
  for (const [key, color] of Object.entries(painting)) {
    const block = board.get(key);
    if (!block) continue;
    const height = Math.max(0, heightOf(key));
    const shape = footprint(block.cell, reach);
    const walls: Piece["walls"] = [];
    if (height > 0) {
      // Melted, blocks stand apart and every wall facing the viewer shows;
      // sharp, a wall rises only from the top of the block beside it.
      const sides: { from: Point; to: Point; base: number }[] = reach
        ? shape.map((from, index) => ({ from, to: shape[(index + 1) % shape.length], base: 0 }))
        : block.sides.map(({ from, to, neighbour }) => ({
            from,
            to,
            base: neighbour && painting[neighbour] ? Math.max(0, heightOf(neighbour)) : 0,
          }));
      for (const { from, to, base } of sides) {
        if (base >= height) continue;
        const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
        if (!length) continue;
        const [nx, ny] = turned([(to[1] - from[1]) / length, (from[0] - to[0]) / length]);
        if (ny <= 0) continue;
        walls.push({
          points: [at(from, base), at(to, base), at(to, height), at(from, height)],
          light: LIGHT_BASE - LIGHT_SWING * nx,
        });
      }
    }
    pieces.push({
      key,
      color,
      walls,
      top: project(shape, height),
      depth: depth(block.cell.center),
      height,
    });
  }
  pieces.sort((a, b) => a.depth - b.depth || a.height - b.height);

  return {
    projection,
    pieces,
    grid: [...board.values()].map(({ cell }) => project(cell.points, 0)),
    outline: (key) => {
      const block = board.get(key);
      if (!block) return null;
      return project(block.cell.points, painting[key] ? Math.max(0, heightOf(key)) : 0);
    },
  };
}

// --- Drawing and picking ----------------------------------------------------

/** A paint colour (#rrggbb) at `light` of its brightness. */
function shaded(color: string, light: number) {
  const value = Number.parseInt(color.slice(1), 16);
  const channel = (shift: number) => Math.round(((value >> shift) & 255) * light);
  return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}

function trace(context: CanvasRenderingContext2D, points: Point[]) {
  context.beginPath();
  points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
  context.closePath();
}

/**
 * Draws a scene. `hairline` is one device pixel in frame units: each face
 * is stroked that wide in its own colour, so no seam shows between faces.
 * `alphaOf` fades pieces (a cleared picture sinking away).
 */
export function drawScene(
  context: CanvasRenderingContext2D,
  scene: Scene,
  {
    hairline,
    gridColor,
    alphaOf,
  }: { hairline: number; gridColor: string | null; alphaOf?: (key: string) => number },
) {
  context.lineJoin = "round";
  if (gridColor) {
    context.strokeStyle = gridColor;
    context.lineWidth = hairline;
    for (const outline of scene.grid) {
      trace(context, outline);
      context.stroke();
    }
  }
  context.lineWidth = hairline;
  for (const { key, color, walls, top } of scene.pieces) {
    context.globalAlpha = alphaOf?.(key) ?? 1;
    for (const { points, light } of walls) {
      context.fillStyle = context.strokeStyle = shaded(color, light);
      trace(context, points);
      context.fill();
      context.stroke();
    }
    context.fillStyle = context.strokeStyle = color;
    trace(context, top);
    context.fill();
    context.stroke();
  }
  context.globalAlpha = 1;
}

function inside(points: Point[], [x, y]: Point) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/**
 * The cell under a point of the frame: the nearest block whose top or a
 * wall it falls on, else the board's cell on the ground beneath it.
 */
export function pickCell(tiling: Tiling, scene: Scene, point: Point): string | null {
  for (let index = scene.pieces.length - 1; index >= 0; index--) {
    const { key, walls, top } = scene.pieces[index];
    if (inside(top, point) || walls.some(({ points }) => inside(points, point))) return key;
  }
  const [x, y] = scene.projection.ground(point);
  if (!inFrame(x, y)) return null;
  const key = tiling.hit(x, y);
  return onBoard(tiling, key) ? key : null;
}
