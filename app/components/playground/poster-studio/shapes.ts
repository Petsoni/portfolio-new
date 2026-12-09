// Shapes: flat figures laid on the poster, each in a box that can move,
// resize and turn. Every shape is a signed distance function (negative
// inside, positive outside), written twice below: in GLSL to draw it with
// smooth edges at any size, and in TypeScript to tell whether a click
// landed on it. The two lists keep the same order and the same formulas.
//
// Local space: the box's centre at 0, x to the right, y down; `b` is the
// box's half-size, in poster widths.

export const SHAPES = [
  { value: "circle", label: "Circle" },
  { value: "square", label: "Rectangle" },
  { value: "triangle", label: "Triangle" },
  { value: "half", label: "Half circle" },
  { value: "ring", label: "Ring" },
  { value: "cross", label: "Cross" },
] as const;

export type ShapeKind = (typeof SHAPES)[number]["value"];

/** The shape's number in the shape shader. */
export const shapeIndex = (shape: ShapeKind) =>
  SHAPES.findIndex((entry) => entry.value === shape);

export const shapeLabel = (shape: ShapeKind) =>
  SHAPES.find((entry) => entry.value === shape)!.label;

// A ring's band, and a cross's arms, as shares of the box.
const RING_BAND = 0.28;
const CROSS_ARM = 0.34;

const GLSL_FORMULAS: Record<ShapeKind, string> = {
  circle: "sdEllipse(p, b)",
  square: "sdBox(p, b)",
  triangle:
    "sdTriangle(p, vec2(0.0, -b.y), vec2(b.x, b.y), vec2(-b.x, b.y))",
  // The top half of an ellipse twice the box's height, cut at its foot.
  half: "max(sdEllipse(p - vec2(0.0, b.y), vec2(b.x, 2.0 * b.y)), p.y - b.y)",
  ring: `abs(sdEllipse(p, b) + ${RING_BAND.toFixed(2)} * min(b.x, b.y) * 0.5) - ${RING_BAND.toFixed(2)} * min(b.x, b.y) * 0.5`,
  cross: `min(sdBox(p, vec2(b.x, b.y * ${CROSS_ARM.toFixed(2)})), sdBox(p, vec2(b.x * ${CROSS_ARM.toFixed(2)}, b.y)))`,
};

/** GLSL for `float shapeDistance(int shape, vec2 p, vec2 b)`. */
export const SHAPE_GLSL = /* glsl */ `
float sdBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

// Not the exact distance off a circle's axis, but its sign is exact and
// it is close enough near the edge, which is all the edge filter reads.
float sdEllipse(vec2 p, vec2 b) {
  return (length(p / b) - 1.0) * min(b.x, b.y);
}

float sdTriangle(vec2 p, vec2 p0, vec2 p1, vec2 p2) {
  vec2 e0 = p1 - p0;
  vec2 e1 = p2 - p1;
  vec2 e2 = p0 - p2;
  vec2 v0 = p - p0;
  vec2 v1 = p - p1;
  vec2 v2 = p - p2;
  vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
  vec2 q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
  vec2 q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
  float s = sign(e0.x * e2.y - e0.y * e2.x);
  vec2 d = min(min(
    vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)),
    vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))),
    vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}

float shapeDistance(int shape, vec2 p, vec2 b) {
  switch (shape) {
${SHAPES.map(
  ({ value }, index) => `    case ${index}: return ${GLSL_FORMULAS[value]};`,
).join("\n")}
  }
  return 1.0;
}
`;

// --- The same, in TypeScript. ----------------------------------------------

type Vec = [number, number];

const length = (x: number, y: number) => Math.hypot(x, y);

function sdBox([x, y]: Vec, [bx, by]: Vec) {
  const dx = Math.abs(x) - bx;
  const dy = Math.abs(y) - by;
  return length(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}

const sdEllipse = ([x, y]: Vec, [bx, by]: Vec) =>
  (length(x / bx, y / by) - 1) * Math.min(bx, by);

/** Inside the triangle or not, which is all a click needs. */
function inTriangle([x, y]: Vec, [bx, by]: Vec) {
  // Apex at (0, -by), base from (-bx, by) to (bx, by): inside when below
  // both slanted edges and above the base.
  const across = (y + by) / (2 * by); // 0 at the apex, 1 at the base
  return across >= 0 && across <= 1 && Math.abs(x) <= bx * across;
}

/** Signed distance from a point (local space) to a shape. */
export function shapeDistance(shape: ShapeKind, p: Vec, b: Vec): number {
  switch (shape) {
    case "circle":
      return sdEllipse(p, b);
    case "square":
      return sdBox(p, b);
    case "triangle":
      // Picking only needs inside or out; the box's distance outside it
      // keeps the click slack working.
      return inTriangle(p, b) ? -1 : Math.max(sdBox(p, b), 0);
    case "half":
      return Math.max(sdEllipse([p[0], p[1] - b[1]], [b[0], 2 * b[1]]), p[1] - b[1]);
    case "ring": {
      const band = RING_BAND * Math.min(b[0], b[1]);
      return Math.abs(sdEllipse(p, b) + band / 2) - band / 2;
    }
    case "cross":
      return Math.min(
        sdBox(p, [b[0], b[1] * CROSS_ARM]),
        sdBox(p, [b[0] * CROSS_ARM, b[1]]),
      );
  }
}
