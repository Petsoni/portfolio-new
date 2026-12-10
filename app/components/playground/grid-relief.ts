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

import {
  FRAME,
  inFrame,
  paintedVertices,
  runsAt,
  vertexId,
  type Cell,
  type Painting,
  type Point,
  type Run,
  type Tiling,
} from "./grid-geometry";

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

// --- Melted parts -----------------------------------------------------------

/** What lies across one segment of a part's outline. */
type Edge =
  /** A melted bend: a wall down to the board. */
  | { kind: "arc" }
  /** Along a cell's side: a wall down to whatever stands beside. */
  | { kind: "side"; neighbour: string | null }
  /** Where a fillet meets its cells: no wall. */
  | { kind: "attached" };

/**
 * A raised piece of the picture: a painted cell's top, melted as the flat
 * picture is, or a fillet over the empty corner an inner bend fills in.
 */
export interface Part {
  /** The board cell it stands over, for the order it draws in. */
  over: string;
  /** The painted cell whose height it stands at. */
  owner: string;
  color: string;
  /** Its outline on the board, clockwise; edge i runs from point i on. */
  points: Point[];
  edges: Edge[];
}

// A melted bend, in this many straight steps.
const ARC_STEPS = 8;
// Below this, in radians, corners add up to a straight line.
const FLAT = 1e-6;

const unit = ([x, y]: Point): Point => {
  const length = Math.hypot(x, y);
  return [x / length, y / length];
};
const along = (vertex: Point, side: Point, reach: number): Point => [
  vertex[0] + side[0] * reach,
  vertex[1] + side[1] * reach,
];

/**
 * The arc that melts a bend: tangent to two sides `reach` from the vertex,
 * from `a`'s side to `b`'s, its centre on the bisector of an `angle` wide.
 * Only `share` of it, from the start or (negative) the end.
 */
function bend(vertex: Point, a: Point, b: Point, angle: number, reach: number, share = 1) {
  const bisector = unit([a[0] + b[0], a[1] + b[1]]);
  const center = along(vertex, bisector, reach / Math.cos(angle / 2));
  const start = along(vertex, a, reach);
  const end = along(vertex, b, reach);
  const from = Math.atan2(start[1] - center[1], start[0] - center[0]);
  let sweep = Math.atan2(end[1] - center[1], end[0] - center[0]) - from;
  if (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < -Math.PI) sweep += 2 * Math.PI;
  const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
  const first = share < 0 ? 1 + share : 0;
  const last = share < 0 ? 1 : share;
  const points: Point[] = [];
  for (let step = 0; step <= ARC_STEPS; step++) {
    const angleAt = from + sweep * (first + ((last - first) * step) / ARC_STEPS);
    points.push([center[0] + radius * Math.cos(angleAt), center[1] + radius * Math.sin(angleAt)]);
  }
  return points;
}

function clockwise(points: Point[]) {
  let area = 0;
  points.forEach(([x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    area += x * ny - nx * y;
  });
  return area > 0;
}

/**
 * The picture's parts, melted `melt` of the way. Each painted cell's top is
 * its own outline with each corner as the melted picture has it: rounded
 * where the cell stands alone there, sharp where cells of its colour meet
 * (rounded across the pair, for two triangles at an outer bend). Where an
 * inner bend's empty corner lies over an unpainted cell, a fillet fills it.
 * Together they are the melted shape, standing at its colour's height.
 *
 * `growing` holds cells still landing, each with how far it has got (the
 * spring's progress, past 1 as it overshoots). A landing cell's top grows
 * from its centre; a neighbour's corner it joins sharpens from round as it
 * comes, and a fillet it makes grows in: the shape forms as one, rather
 * than the joined outline appearing at once round a cell still to come.
 */
export function partsOf(
  tiling: Tiling,
  painting: Painting,
  melt: number,
  growing?: Map<string, number>,
): Part[] {
  const board = boardOf(tiling);
  const reach = (melt * tiling.side) / 2;
  const cache = (picture: Painting) => {
    const found = new Map<string, Run[]>();
    return (id: string) => {
      let at = found.get(id);
      if (!at) found.set(id, (at = runsAt(tiling, picture, id)));
      return at;
    };
  };
  const runs = cache(painting);
  // The picture as it stood before the landing cells: their neighbours'
  // corners as they were.
  const landed = growing?.size
    ? cache(Object.fromEntries(Object.entries(painting).filter(([key]) => !growing.has(key))))
    : null;
  // How far the landing cells in a run have come: the least of them.
  const landing = (run: Run) => {
    let least = 1;
    for (const { key } of run.corners) {
      const share = growing?.get(key);
      if (share !== undefined) least = Math.min(least, Math.max(0, share));
    }
    return least;
  };

  const parts: Part[] = [];
  for (const [key, color] of Object.entries(painting)) {
    const block = board.get(key);
    if (!block) continue;
    const corners = block.cell.points;
    const points: Point[] = [];
    const edges: Edge[] = [];
    corners.forEach((vertex, index) => {
      const run = reach
        ? runs(vertexId(vertex)).find(
            (r) => r.color === color && r.corners.some((c) => c.key === key),
          )
        : undefined;
      const own = run?.corners.find((c) => c.key === key);
      let shape: Point[] = [vertex];
      // A corner a landing cell joins: round as it was, sharpening as the
      // cell comes.
      const before =
        run && landed && !growing!.has(key) && run.corners.some((c) => growing!.has(c.key))
          ? landed(vertexId(vertex)).find(
              (r) => r.color === color && r.corners.some((c) => c.key === key),
            )
          : undefined;
      if (before && own && before.corners.length === 1 && run!.corners.length > 1) {
        const left = reach * (1 - landing(run!));
        if (left > FLAT) shape = bend(vertex, own.sides[0], own.sides[1], own.angle, left);
      } else if (run && own && run.corners.length === 1) {
        shape = bend(vertex, own.sides[0], own.sides[1], own.angle, reach);
      } else if (run && own && run.open.length === 2 && run.angle < Math.PI - FLAT) {
        // Two cells at an outer bend share one rounded corner: this cell
        // takes its half, from its open side to the side they share.
        const [first, second] = run.open.map((end) => {
          const holder = run.corners.find((c) => c.ends.includes(end))!;
          return holder.sides[holder.ends.indexOf(end)];
        });
        const ownOpen = run.open.find((end) => own.ends.includes(end));
        const opensBefore = ownOpen === own.ends[0];
        const [a, b] = ownOpen === run.open[0] ? [first, second] : [second, first];
        shape = opensBefore
          ? bend(vertex, a, b, run.angle, reach, 0.5)
          : bend(vertex, b, a, run.angle, reach, -0.5);
      }
      shape.forEach((point, step) => {
        points.push(point);
        edges.push(
          step < shape.length - 1
            ? { kind: "arc" }
            : { kind: "side", neighbour: block.sides[index].neighbour },
        );
      });
    });
    // A landing cell grows from its centre with the spring.
    const grown = growing?.get(key);
    const [cx, cy] = block.cell.center;
    const scaled =
      grown === undefined
        ? points
        : points.map(([x, y]): Point => [
            cx + (x - cx) * Math.max(0, grown),
            cy + (y - cy) * Math.max(0, grown),
          ]);
    parts.push({ over: key, owner: key, color, points: scaled, edges });
  }

  if (!reach) return parts;
  for (const id of paintedVertices(tiling, painting)) {
    const around = tiling.around.get(id) ?? [];
    // A vertex on the frame's edge, with cells missing round it, has no
    // whole corner to fill.
    const turn = around.reduce((sum, { key, corner }) => {
      const p = tiling.cell(key)!.points;
      const v = p[corner];
      const a = unit([p.at(corner - 1)![0] - v[0], p.at(corner - 1)![1] - v[1]]);
      const b = unit([p[(corner + 1) % p.length][0] - v[0], p[(corner + 1) % p.length][1] - v[1]]);
      return sum + Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    }, 0);
    if (Math.abs(turn - 2 * Math.PI) > 1e-3) continue;
    for (const run of runs(id)) {
      if (run.open.length !== 2 || run.angle <= Math.PI + FLAT) continue;
      const inRun = new Set(run.corners.map(({ key }) => key));
      const gap = around.filter(({ key }) => !inRun.has(key)).map(({ key }) => key);
      // Only into empty board: a fillet never paints over another colour.
      if (!gap.length || gap.some((key) => painting[key] || !board.has(key))) continue;
      const [a, b] = run.open.map((end) => {
        const holder = run.corners.find((c) => c.ends.includes(end))!;
        return holder.sides[holder.ends.indexOf(end)];
      });
      // A fillet a landing cell makes grows in with it.
      const filletReach = reach * landing(run);
      if (filletReach <= FLAT) continue;
      const arc = bend(run.vertex, a, b, 2 * Math.PI - run.angle, filletReach);
      let points: Point[] = [run.vertex, ...arc];
      let edges: Edge[] = [
        { kind: "attached" },
        ...arc.slice(1).map((): Edge => ({ kind: "arc" })),
        { kind: "attached" },
      ];
      if (!clockwise(points)) {
        points = [...points].reverse();
        // Reversed, each edge runs the other way: edge i now spans what
        // edge n - 2 - i did, and the closing edge stays the closing one.
        edges = [...edges.slice(0, -1).reverse(), edges.at(-1)!];
      }
      parts.push({ over: gap[0], owner: run.corners[0].key, color: run.color, points, edges });
    }
  }
  return parts;
}

// --- The scene --------------------------------------------------------------

export interface Piece {
  /** The cell a pointer over it means: the one it stands over. */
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

/**
 * The scene for a picture's parts and a view. `heightOf` says how high a
 * painted cell stands now (its colour's height, partway while it rises).
 */
export function sceneOf(
  tiling: Tiling,
  painting: Painting,
  parts: Part[],
  heightOf: (key: string) => number,
  view: View,
  tallest: number,
): Scene {
  const board = boardOf(tiling);
  const projection = projectionOf(view, tallest);
  const { at, depth, turned } = projection;
  const standing = (key: string) => Math.max(0, heightOf(key));

  const pieces: (Piece & { depth: number; height: number })[] = [];
  for (const { over, owner, color, points, edges } of parts) {
    const block = board.get(over);
    if (!block) continue;
    const height = standing(owner);
    const walls: Piece["walls"] = [];
    if (height > 0) {
      points.forEach((from, index) => {
        const edge = edges[index];
        if (edge.kind === "attached") return;
        const to = points[(index + 1) % points.length];
        // A wall rises from the top of what stands beside it, or the board.
        const base =
          edge.kind === "side" && edge.neighbour && painting[edge.neighbour]
            ? standing(edge.neighbour)
            : 0;
        if (base >= height) return;
        const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
        if (!length) return;
        const [nx, ny] = turned([(to[1] - from[1]) / length, (from[0] - to[0]) / length]);
        if (ny <= 0) return;
        walls.push({
          points: [at(from, base), at(to, base), at(to, height), at(from, height)],
          light: LIGHT_BASE - LIGHT_SWING * nx,
        });
      });
    }
    pieces.push({
      key: over,
      color,
      walls,
      top: points.map((point) => at(point, height)),
      depth: depth(block.cell.center),
      height,
    });
  }
  // Back to front, cell by cell; within a cell, low to high.
  pieces.sort((a, b) => a.depth - b.depth || a.height - b.height);

  return {
    projection,
    pieces,
    grid: [...board.values()].map(({ cell }) => cell.points.map((point) => at(point, 0))),
    outline: (key) => {
      const block = board.get(key);
      if (!block) return null;
      const height = painting[key] ? standing(key) : 0;
      return block.cell.points.map((point) => at(point, height));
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
