// The frame round a selection, which its grips sit on, and how resizing
// or turning that frame carries every item inside it. One shape's frame
// is its own box, turned with it; anything else (a stroke, or several
// items) gets the upright box round it all.

import {
  itemBounds,
  unionBounds,
  type Item,
  type ItemChange,
} from "./model";

/** A box in poster space, turned `angle` radians about its centre. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
}

type Changes = { id: number; change: ItemChange }[];

// A frame thinner than this on an axis (poster widths) doesn't scale
// along it: there is nothing there to stretch.
const FLAT = 1e-6;

/** An angle in (−π, π]. */
export const wrapAngle = (angle: number) =>
  Math.atan2(Math.sin(angle), Math.cos(angle));

/** A point in a frame's own space: its centre at 0, its turn undone. */
export function toFrame(frame: Frame, x: number, y: number): [number, number] {
  const dx = x - frame.x;
  const dy = y - frame.y;
  const cos = Math.cos(frame.angle);
  const sin = Math.sin(frame.angle);
  return [cos * dx + sin * dy, -sin * dx + cos * dy];
}

/** A point in a frame's own space, back in poster space. */
export function fromFrame(frame: Frame, x: number, y: number): [number, number] {
  const cos = Math.cos(frame.angle);
  const sin = Math.sin(frame.angle);
  return [frame.x + cos * x - sin * y, frame.y + sin * x + cos * y];
}

/** The frame round a selection, or null for none. */
export function frameOf(items: Item[]): Frame | null {
  if (!items.length) return null;
  const [only] = items;
  if (items.length === 1 && only.type === "shape") {
    return { x: only.x, y: only.y, w: only.w, h: only.h, angle: only.angle };
  }
  const box = unionBounds(items.map(itemBounds));
  return {
    x: (box.minX + box.maxX) / 2,
    y: (box.minY + box.maxY) / 2,
    w: box.maxX - box.minX,
    h: box.maxY - box.minY,
    angle: 0,
  };
}

/** Moves a stroke's points through `map`, which works in poster space. */
const mapPoints = (
  item: Extract<Item, { type: "stroke" }>,
  map: (x: number, y: number) => [number, number],
) =>
  item.points.map((point) => {
    const [x, y] = map(point.x + item.dx, point.y + item.dy);
    return { x: x - item.dx, y: y - item.dy, p: point.p };
  });

/**
 * The changes that carry items from one frame to another of the same turn:
 * every point keeps its place in the frame, scaled with it. A shape scales
 * along its own sides (exactly, when it sits square in the frame); a
 * stroke's line keeps its weight, as in a design tool.
 */
export function refit(items: Item[], from: Frame, to: Frame): Changes {
  const sx = from.w > FLAT ? to.w / from.w : 1;
  const sy = from.h > FLAT ? to.h / from.h : 1;
  const map = (x: number, y: number) => {
    const [lx, ly] = toFrame(from, x, y);
    return fromFrame(to, lx * sx, ly * sy);
  };
  return items.map((item) => {
    if (item.type === "stroke") {
      return { id: item.id, change: { points: mapPoints(item, map) } };
    }
    const [x, y] = map(item.x, item.y);
    const turn = item.angle - from.angle;
    const along = Math.hypot(sx * Math.cos(turn), sy * Math.sin(turn));
    const across = Math.hypot(sx * Math.sin(turn), sy * Math.cos(turn));
    return {
      id: item.id,
      change: { x, y, w: item.w * along, h: item.h * across },
    };
  });
}

/** The changes that turn items `by` radians about a pivot. */
export function turnAbout(
  items: Item[],
  [pivotX, pivotY]: [number, number],
  by: number,
): Changes {
  const cos = Math.cos(by);
  const sin = Math.sin(by);
  const turn = (x: number, y: number): [number, number] => [
    pivotX + cos * (x - pivotX) - sin * (y - pivotY),
    pivotY + sin * (x - pivotX) + cos * (y - pivotY),
  ];
  return items.map((item) => {
    if (item.type === "stroke") {
      return { id: item.id, change: { points: mapPoints(item, turn) } };
    }
    const [x, y] = turn(item.x, item.y);
    return { id: item.id, change: { x, y, angle: wrapAngle(item.angle + by) } };
  });
}
