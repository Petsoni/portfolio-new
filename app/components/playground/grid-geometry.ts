// ---------------------------------------------------------------------------
// Grid geometry for the Grid Paint frame: four tilings of one square frame,
// each able to list its cells, outline them, and say which cell a point is
// in. Pure math, so the server and the client draw the same grid.
//
// Every tiling at a density keeps the square grid's cell area: switching
// the shape changes the cells, not the grain.
// ---------------------------------------------------------------------------

/** Side of the frame in viewBox units. Divisible by every density. */
export const FRAME = 960;

export type Shape = "square" | "hexagon" | "triangle" | "diamond";

export type Point = readonly [number, number];

export interface Cell {
  key: string;
  points: Point[];
  /** The polygon as an SVG `points` attribute. */
  svgPoints: string;
  /** Centroid: where a painting is sampled when it moves to another grid. */
  center: Point;
  /**
   * Where the keyboard cursor sits in this cell. Stepping from an anchor by
   * the tiling's `step` always lands inside a neighbour, never on an edge.
   */
  anchor: Point;
}

export interface Tiling {
  cells: Cell[];
  cell: (key: string) => Cell | undefined;
  /** Key of the cell under a point (the point may be outside the frame). */
  hit: (x: number, y: number) => string;
  /** One keyboard step: right by step[0], down by step[1]. */
  step: Point;
  /** Spacing of the samples along a drag, so a stroke skips no cell. */
  sampleGap: number;
  /** The grid lines: every edge between cells, once. */
  edges: Edge[];
}

export interface Edge {
  /** The edge as an SVG path. */
  path: string;
  /** The keys of the cells either side: two, or one on the grid's rim. */
  cells: string[];
}

export function inFrame(x: number, y: number) {
  return x >= 0 && x < FRAME && y >= 0 && y < FRAME;
}

// One decimal is a twentieth of a pixel at the frame's largest size, and
// keeps the server HTML of a fine grid small.
const round = (value: number) => Math.round(value * 10) / 10;

interface Candidate {
  key: string;
  points: Point[];
  /** Offset of the anchor from the centroid, or an absolute anchor. */
  anchor: (center: Point) => Point;
}

function buildCell({ key, points, anchor }: Candidate): Cell {
  const center: Point = [
    points.reduce((sum, [x]) => sum + x, 0) / points.length,
    points.reduce((sum, [, y]) => sum + y, 0) / points.length,
  ];
  return {
    key,
    points,
    svgPoints: points.map(([x, y]) => `${round(x)},${round(y)}`).join(" "),
    center,
    anchor: anchor(center),
  };
}

// Keeps the candidates whose polygon reaches into the frame.
function visible({ points }: Candidate) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return (
    Math.min(...xs) < FRAME &&
    Math.max(...xs) > 0 &&
    Math.min(...ys) < FRAME &&
    Math.max(...ys) > 0
  );
}

function assemble(
  candidates: Candidate[],
  hit: Tiling["hit"],
  step: Point,
  side: number,
): Tiling {
  const cells = candidates.filter(visible).map(buildCell);
  const byKey = new Map(cells.map((cell) => [cell.key, cell]));
  // Neighbours share an edge: rounded, its two ends name it the same from
  // either side.
  const edges = new Map<string, Edge>();
  for (const { key, points } of cells) {
    points.forEach((point, index) => {
      const [from, to] = [point, points[(index + 1) % points.length]]
        .map(([x, y]) => `${round(x)},${round(y)}`)
        .sort();
      const id = `${from} ${to}`;
      const edge = edges.get(id);
      if (edge) edge.cells.push(key);
      else edges.set(id, { path: `M${from}L${to}`, cells: [key] });
    });
  }
  return {
    cells,
    cell: (key) => byKey.get(key),
    hit,
    step,
    // A quarter of the square cell's side is under half the narrowest
    // cell's inradius (the triangle's, 0.44 of the side).
    sampleGap: side / 4,
    edges: [...edges.values()],
  };
}

// Square cells of side a.
function squareTiling(a: number, across: number): Tiling {
  const candidates: Candidate[] = [];
  for (let row = 0; row < across; row++) {
    for (let col = 0; col < across; col++) {
      const x = col * a;
      const y = row * a;
      candidates.push({
        key: `${col},${row}`,
        points: [
          [x, y],
          [x + a, y],
          [x + a, y + a],
          [x, y + a],
        ],
        anchor: (center) => center,
      });
    }
  }
  const hit = (x: number, y: number) =>
    `${Math.floor(x / a)},${Math.floor(y / a)}`;
  return assemble(candidates, hit, [a, a], a);
}

// Pointy-top hexagons in offset rows, odd rows shoved right by half a cell
// (the "odd-r" layout). R is the corner radius, w the width across flats.
function hexagonTiling(a: number): Tiling {
  const radius = a * Math.sqrt(2 / (3 * Math.sqrt(3)));
  const width = Math.sqrt(3) * radius;
  const rowHeight = 1.5 * radius;
  const parity = (row: number) => ((row % 2) + 2) % 2;

  const corners: Point[] = [
    [0, -radius],
    [width / 2, -radius / 2],
    [width / 2, radius / 2],
    [0, radius],
    [-width / 2, radius / 2],
    [-width / 2, -radius / 2],
  ];

  const candidates: Candidate[] = [];
  const rows = Math.ceil(FRAME / rowHeight) + 1;
  const cols = Math.ceil(FRAME / width) + 1;
  for (let row = 0; row <= rows; row++) {
    for (let col = -1; col <= cols; col++) {
      const cx = width * (col + 0.5 * parity(row));
      const cy = rowHeight * row;
      candidates.push({
        key: `${col},${row}`,
        points: corners.map(([dx, dy]) => [cx + dx, cy + dy] as const),
        // A quarter cell right of the centre: a step down then lands in the
        // shifted row's right-hand cell instead of on the edge between two.
        anchor: ([x, y]) => [x + width / 4, y],
      });
    }
  }

  // Pixel to axial coordinates, rounded in cube space, then to offset rows.
  const hit = (x: number, y: number) => {
    const q = ((Math.sqrt(3) / 3) * x - y / 3) / radius;
    const r = ((2 / 3) * y) / radius;
    const s = -q - r;
    let rq = Math.round(q);
    let rr = Math.round(r);
    const rs = Math.round(s);
    const dq = Math.abs(rq - q);
    const dr = Math.abs(rr - r);
    const ds = Math.abs(rs - s);
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    return `${rq + (rr - parity(rr)) / 2},${rr}`;
  };

  return assemble(candidates, hit, [width, rowHeight], a);
}

// Equilateral triangles of side b in rows of height h, pointing down and up
// in turn. Cells are indexed in skewed coordinates (s along a row, t down
// the rows): each unit rhombus splits into a down and an up triangle.
function triangleTiling(a: number): Tiling {
  const side = a * Math.sqrt(4 / Math.sqrt(3));
  const height = (side * Math.sqrt(3)) / 2;
  const toFrame = (s: number, t: number): Point => [
    (s + t / 2) * side,
    t * height,
  ];

  const candidates: Candidate[] = [];
  const rows = Math.ceil(FRAME / height);
  for (let t = 0; t < rows; t++) {
    const first = Math.floor(-(t + 1) / 2) - 1;
    const last = Math.ceil(FRAME / side - t / 2) + 1;
    for (let s = first; s <= last; s++) {
      // A third of the way down the row sits inside either triangle, on
      // its centre line, in every row: cursor steps stay inside cells.
      const anchor = ([x]: Point): Point => [x, (t + 1 / 3) * height];
      candidates.push({
        key: `${s},${t},0`,
        points: [toFrame(s, t), toFrame(s + 1, t), toFrame(s, t + 1)],
        anchor,
      });
      candidates.push({
        key: `${s},${t},1`,
        points: [toFrame(s + 1, t), toFrame(s + 1, t + 1), toFrame(s, t + 1)],
        anchor,
      });
    }
  }

  const hit = (x: number, y: number) => {
    const t = y / height;
    const s = x / side - t / 2;
    const i = Math.floor(s);
    const j = Math.floor(t);
    const half = s - i + (t - j) < 1 ? 0 : 1;
    return `${i},${j},${half}`;
  };

  return assemble(candidates, hit, [side / 2, height], a);
}

// Diamonds twice as wide as tall, the isometric tile of pixel art. Indexed
// on the diamond axes: u runs down-right, v down-left.
function diamondTiling(a: number): Tiling {
  const dw = 2 * a;
  const dh = a;
  const toFrame = (u: number, v: number): Point => [
    ((u - v) * dw) / 2,
    ((u + v) * dh) / 2,
  ];

  const candidates: Candidate[] = [];
  const uMax = Math.ceil(FRAME / dw + FRAME / dh);
  const vMin = Math.floor(-FRAME / dw) - 1;
  const vMax = Math.ceil(FRAME / dh);
  for (let u = -1; u <= uMax; u++) {
    for (let v = vMin; v <= vMax; v++) {
      candidates.push({
        key: `${u},${v}`,
        points: [
          toFrame(u, v),
          toFrame(u + 1, v),
          toFrame(u + 1, v + 1),
          toFrame(u, v + 1),
        ],
        // A quarter cell below the centre: half steps sideways then zigzag
        // through the row, and full steps down keep to the column.
        anchor: ([x, y]) => [x, y + dh / 4],
      });
    }
  }

  const hit = (x: number, y: number) =>
    `${Math.floor(x / dw + y / dh)},${Math.floor(y / dh - x / dw)}`;

  return assemble(candidates, hit, [dw / 2, dh], a);
}

const cache = new Map<string, Tiling>();

/** The tiling for a shape, its cells as big as a square grid `across` wide. */
export function getTiling(shape: Shape, across: number): Tiling {
  const id = `${shape}:${across}`;
  let tiling = cache.get(id);
  if (!tiling) {
    const a = FRAME / across;
    tiling =
      shape === "square"
        ? squareTiling(a, across)
        : shape === "hexagon"
          ? hexagonTiling(a)
          : shape === "triangle"
            ? triangleTiling(a)
            : diamondTiling(a);
    cache.set(id, tiling);
  }
  return tiling;
}

/**
 * A single cell of a shape, scaled into a box of the given size: the glyph
 * for the shape picker is the very tile it draws.
 */
export function shapeGlyph(shape: Shape, box: number): string {
  // A coarse grid, and the cell at the middle of the frame; for triangles,
  // the one pointing up beside it.
  const tiling = getTiling(shape, 4);
  const key = tiling.hit(FRAME / 2, FRAME / 2);
  const middle = tiling.cell(
    shape === "triangle" ? key.replace(/,0$/, ",1") : key,
  )!;
  const xs = middle.points.map(([x]) => x);
  const ys = middle.points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const extent = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY);
  const scale = box / extent;
  // Centre the tile in the box along its shorter side.
  const offsetX = (box - (Math.max(...xs) - minX) * scale) / 2;
  const offsetY = (box - (Math.max(...ys) - minY) * scale) / 2;
  return middle.points
    .map(
      ([x, y]) =>
        `${round((x - minX) * scale + offsetX)},${round((y - minY) * scale + offsetY)}`,
    )
    .join(" ");
}

// Points closer than this, in viewBox units, are one point: a hexagon's or
// a diamond's side corners sit on its middle line, give or take rounding.
const EPSILON = 1e-6;

/**
 * One side of a convex polygon cut along the line y = cut: `above` keeps
 * the part over it. The two points on the cut come out last and first, so
 * the side's outline runs from one end of the cut round to the other.
 */
function sideOf(points: Point[], cut: number, above: boolean): Point[] {
  const inside = ([, y]: Point) => (above ? cut - y : y - cut) >= -EPSILON;
  const out: Point[] = [];
  points.forEach((current, index) => {
    const previous = points.at(index - 1)!;
    if (inside(current) !== inside(previous)) {
      const t = (cut - previous[1]) / (current[1] - previous[1]);
      out.push([previous[0] + (current[0] - previous[0]) * t, cut]);
    }
    if (inside(current)) out.push(current);
  });
  const side = out.filter((point, index) => {
    const previous = out.at(index - 1)!;
    return Math.hypot(point[0] - previous[0], point[1] - previous[1]) > EPSILON;
  });
  // Start just after the cut, so the outline ends on its other end.
  const onCut = (point: Point) => Math.abs(point[1] - cut) <= EPSILON;
  const last = side.findIndex(
    (point, index) => onCut(point) && onCut(side[(index + 1) % side.length]),
  );
  return [...side.slice(last + 1), ...side.slice(0, last + 1)];
}

/**
 * A cell cut across its middle, the way a flip clock's card is. Each half
 * is an SVG path that starts and ends on the cut and is left open: it
 * fills whole, but a stroke draws only its outer edges, never the cut.
 */
export function cellHalves(cell: Cell): { top: string; bottom: string } {
  const ys = cell.points.map(([, y]) => y);
  const cut = (Math.min(...ys) + Math.max(...ys)) / 2;
  const path = (points: Point[]) =>
    points
      .map(([x, y], index) => `${index ? "L" : "M"}${round(x)},${round(y)}`)
      .join("");
  return {
    top: path(sideOf(cell.points, cut, true)),
    bottom: path(sideOf(cell.points, cut, false)),
  };
}

/**
 * The cells in rows whose centres sit at one height, top to bottom. A
 * row's cells share their top and bottom, so they share their middle too.
 */
export function cellRows(tiling: Tiling): Cell[][] {
  const rows = new Map<number, Cell[]>();
  for (const cell of tiling.cells) {
    const y = round(cell.center[1]);
    rows.set(y, [...(rows.get(y) ?? []), cell]);
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

// How far inside the frame a clamped cursor sits: a hair, in viewBox units.
const EDGE_INSET = 0.5;

const clamp = (value: number) =>
  Math.min(Math.max(value, EDGE_INSET), FRAME - EDGE_INSET);

/**
 * The cell under the keyboard cursor. The cursor is a point on the anchors'
 * lattice that may sit up to a step outside the frame, where a cut cell's
 * anchor is: it names the cell at the nearest point inside.
 */
export function cursorCell(tiling: Tiling, [x, y]: Point): string {
  return tiling.hit(clamp(x), clamp(y));
}

// Lattice steps the cursor may take in one key press to find a new cell:
// off the frame's edge, a step can end in the cell it started from.
const MAX_STEPS_PER_MOVE = 3;

/**
 * One key press of the cursor. It moves by the tiling's step, so it stays
 * on the anchors' lattice and lands inside the next cell; where a step
 * ends in the same cell (by a cut edge cell) it takes another. A move
 * that would leave every cell behind (off the frame) is refused.
 */
export function moveCursor(
  tiling: Tiling,
  [x, y]: Point,
  [dx, dy]: Point,
): Point {
  const [stepX, stepY] = tiling.step;
  const from = cursorCell(tiling, [x, y]);
  const reach = (value: number, step: number) =>
    value > -step && value < FRAME + step;
  for (let steps = 1; steps <= MAX_STEPS_PER_MOVE; steps++) {
    const next: Point = [x + dx * stepX * steps, y + dy * stepY * steps];
    if (!reach(next[0], stepX) || !reach(next[1], stepY)) break;
    if (cursorCell(tiling, next) !== from) return next;
  }
  return [x, y];
}

export type Painting = Readonly<Record<string, string>>;

/** Carries a painting into another grid: each new cell takes the color
 * under its centre. */
export function resample(
  painting: Painting,
  from: Tiling,
  to: Tiling,
): Painting {
  const next: Record<string, string> = {};
  for (const cell of to.cells) {
    const color = painting[from.hit(cell.center[0], cell.center[1])];
    if (color) next[cell.key] = color;
  }
  return next;
}
