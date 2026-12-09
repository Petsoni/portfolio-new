// The poster as data: its format, paper and image, and its items (strokes
// and shapes) from the bottom up, plus the undo history. Every item keeps
// everything it was made with, so any of it can change later and the
// poster simply draws again. Order matters: an item blends with whatever
// lies under it.

import type { BlendMode } from "./blend";
import { brushById, strokeWidth, type BrushId } from "./brushes";
import {
  distanceToPath,
  inBounds,
  strokePath,
  type Bounds,
  type InputPoint,
} from "./geometry";
import { shapeDistance, type ShapeKind } from "./shapes";

export const FORMATS = [
  // The A series' sides run 1 : √2, so A4 stands for all of them.
  { value: "a4", label: "A4", ratio: Math.SQRT2 },
  { value: "portrait", label: "4:5", ratio: 5 / 4 },
  { value: "story", label: "9:16", ratio: 16 / 9 },
  { value: "square", label: "1:1", ratio: 1 },
] as const;

export type FormatId = (typeof FORMATS)[number]["value"];

/** The poster's height, in widths. */
export const formatRatio = (format: FormatId) =>
  FORMATS.find((entry) => entry.value === format)!.ratio;

/** How an item lies on the paper. */
export interface InkStyle {
  /** #rrggbb */
  color: string;
  /** 0–1. */
  opacity: number;
  mode: BlendMode;
}

/** What a stroke is drawn with, besides its ink. */
export interface PenStyle {
  brush: BrushId;
  /** The Size slider, 0–100. */
  size: number;
}

export interface Stroke extends InkStyle, PenStyle {
  type: "stroke";
  id: number;
  /** Drives every random choice the brush makes, so a stroke redraws the same. */
  seed: number;
  points: InputPoint[];
  /** How far the stroke has been moved since it was drawn. */
  dx: number;
  dy: number;
}

export interface ShapeItem extends InkStyle {
  type: "shape";
  id: number;
  shape: ShapeKind;
  /** The centre, in poster space. */
  x: number;
  y: number;
  /** The box, in poster widths. */
  w: number;
  h: number;
  /** The turn, in radians, clockwise. */
  angle: number;
}

export type Item = Stroke | ShapeItem;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** An item before it has an id: one being drawn, or one in a layout. */
export type Draft = DistributiveOmit<Item, "id">;

/** What an edit may change; each item takes the parts that are its own. */
export type ItemChange = Partial<
  InkStyle &
    PenStyle &
    Pick<ShapeItem, "shape" | "x" | "y" | "w" | "h" | "angle"> &
    Pick<Stroke, "dx" | "dy" | "points">
>;

const STROKE_KEYS = ["color", "opacity", "mode", "brush", "size", "dx", "dy", "points"];
const SHAPE_KEYS = ["color", "opacity", "mode", "shape", "x", "y", "w", "h", "angle"];

export interface PosterImage {
  bitmap: ImageBitmap;
  name: string;
}

export interface Poster {
  format: FormatId;
  /** #rrggbb; null until the paper tokens resolve in the browser. */
  paper: string | null;
  image: PosterImage | null;
  items: Item[];
}

// --- Where items are. -----------------------------------------------------

/** A point in a shape's own space: its centre at 0, its turn undone. */
export function toShapeSpace(
  shape: ShapeItem,
  x: number,
  y: number,
): [number, number] {
  const dx = x - shape.x;
  const dy = y - shape.y;
  const cos = Math.cos(shape.angle);
  const sin = Math.sin(shape.angle);
  return [cos * dx + sin * dy, -sin * dx + cos * dy];
}

/** A point in a shape's own space, back in poster space. */
export function fromShapeSpace(
  shape: ShapeItem,
  x: number,
  y: number,
): [number, number] {
  const cos = Math.cos(shape.angle);
  const sin = Math.sin(shape.angle);
  return [shape.x + cos * x - sin * y, shape.y + sin * x + cos * y];
}

/** The box round a shape, turned or not. */
export function shapeBounds(shape: ShapeItem, margin = 0): Bounds {
  const cos = Math.abs(Math.cos(shape.angle));
  const sin = Math.abs(Math.sin(shape.angle));
  const reachX = (cos * shape.w + sin * shape.h) / 2 + margin;
  const reachY = (sin * shape.w + cos * shape.h) / 2 + margin;
  return {
    minX: shape.x - reachX,
    minY: shape.y - reachY,
    maxX: shape.x + reachX,
    maxY: shape.y + reachY,
  };
}

function hits(item: Item, x: number, y: number, slack: number) {
  if (item.type === "shape") {
    const local = toShapeSpace(item, x, y);
    return shapeDistance(item.shape, local, [item.w / 2, item.h / 2]) <= slack;
  }
  const brush = brushById(item.brush);
  const scatter = brush.kind === "stamp" ? brush.scatter : 0;
  const reach = strokeWidth(brush, item.size) * (0.5 + scatter) + slack;
  const { samples, bounds } = strokePath(item.points);
  const px = x - item.dx;
  const py = y - item.dy;
  return (
    inBounds(bounds, px, py, reach) && distanceToPath(samples, px, py) <= reach
  );
}

/** The box round everything an item covers. */
export function itemBounds(item: Item): Bounds {
  if (item.type === "shape") return shapeBounds(item);
  const brush = brushById(item.brush);
  const scatter = brush.kind === "stamp" ? brush.scatter : 0;
  const reach = strokeWidth(brush, item.size) * (0.5 + scatter);
  const { bounds } = strokePath(item.points);
  return {
    minX: bounds.minX + item.dx - reach,
    minY: bounds.minY + item.dy - reach,
    maxX: bounds.maxX + item.dx + reach,
    maxY: bounds.maxY + item.dy + reach,
  };
}

/** The box round several boxes. */
export function unionBounds(boxes: Bounds[]): Bounds {
  return {
    minX: Math.min(...boxes.map((box) => box.minX)),
    minY: Math.min(...boxes.map((box) => box.minY)),
    maxX: Math.max(...boxes.map((box) => box.maxX)),
    maxY: Math.max(...boxes.map((box) => box.maxY)),
  };
}

/** Whether two boxes overlap. */
export const overlaps = (a: Bounds, b: Bounds) =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** The topmost item within `slack` of a point, if any. */
export function itemAt(items: Item[], x: number, y: number, slack: number) {
  for (let index = items.length - 1; index >= 0; index--) {
    if (hits(items[index], x, y, slack)) return items[index];
  }
}

// --- Changes and the history. ---------------------------------------------

export interface State {
  poster: Poster;
  history: Poster[];
  /**
   * The last change that can merge with the next one, so dragging a slider
   * or an item is one step to undo, not a hundred.
   */
  merging: string | null;
}

export type Action =
  | { type: "add"; item: Item }
  /** Several items laid on top, as one step: a paste. */
  | { type: "insert"; items: Item[] }
  /** Changes to one item or several, as one step: a group moves as one. */
  | { type: "edit"; changes: { id: number; change: ItemChange }[] }
  /** The next change starts an undo step of its own: a drag began or ended. */
  | { type: "settle" }
  | { type: "delete"; ids: number[] }
  /** Each item one place up (1) or down (−1), past the next one not moving. */
  | { type: "reorder"; ids: number[]; by: 1 | -1 }
  /** A whole new picture: a layout, or a remix of this one. */
  | { type: "load"; paper: string; items: Item[] }
  | { type: "clear" }
  | { type: "format"; format: FormatId }
  | { type: "paper"; paper: string }
  | { type: "image"; image: PosterImage | null }
  | { type: "undo" };

const HISTORY_LIMIT = 50;

/**
 * A change to the poster. One that merges with the change before it keeps
 * that change's undo step instead of adding its own.
 */
function change(state: State, poster: Poster, merging: string | null): State {
  const merges = merging !== null && merging === state.merging;
  return {
    poster,
    merging,
    history: merges
      ? state.history
      : [...state.history, state.poster].slice(-HISTORY_LIMIT),
  };
}

export function reducer(state: State, action: Action): State {
  const { poster } = state;
  switch (action.type) {
    case "add":
      return change(
        state,
        { ...poster, items: [...poster.items, action.item] },
        null,
      );
    case "insert":
      if (!action.items.length) return state;
      return change(
        state,
        { ...poster, items: [...poster.items, ...action.items] },
        null,
      );
    case "edit": {
      const byId = new Map(action.changes.map(({ id, change }) => [id, change]));
      // The merge key names what the change asks to set, not what happened
      // to differ: a drag that snaps to a guide, or runs straight across,
      // leaves one coordinate still for a while, and must stay one step.
      const asked = new Set<string>();
      let changed = false;
      const items = poster.items.map((item) => {
        const edit = byId.get(item.id);
        if (!edit) return item;
        const own = item.type === "shape" ? SHAPE_KEYS : STROKE_KEYS;
        const keys = (Object.keys(edit) as (keyof ItemChange)[]).filter((key) =>
          own.includes(key),
        );
        keys.forEach((key) => asked.add(key));
        const differ = keys.filter((key) => item[key as keyof Item] !== edit[key]);
        if (!differ.length) return item;
        changed = true;
        const next: Item = { ...item };
        for (const key of differ) Object.assign(next, { [key]: edit[key] });
        return next;
      });
      if (!changed) return state;
      const ids = [...byId.keys()].sort((a, b) => a - b).join();
      return change(state, { ...poster, items }, `edit:${ids}:${[...asked].sort().join()}`);
    }
    case "settle":
      return state.merging === null ? state : { ...state, merging: null };
    case "delete": {
      const items = poster.items.filter((entry) => !action.ids.includes(entry.id));
      if (items.length === poster.items.length) return state;
      return change(state, { ...poster, items }, null);
    }
    case "reorder": {
      // Walk from the end the items move towards, swapping each moving item
      // with a still neighbour: a block moves as one, keeping its order.
      const items = [...poster.items];
      const moving = (index: number) => action.ids.includes(items[index].id);
      const indexes = items.map((_, index) => index);
      if (action.by > 0) indexes.reverse();
      let changed = false;
      for (const index of indexes) {
        const next = index + action.by;
        if (!moving(index) || next < 0 || next >= items.length || moving(next)) {
          continue;
        }
        [items[index], items[next]] = [items[next], items[index]];
        changed = true;
      }
      return changed ? change(state, { ...poster, items }, null) : state;
    }
    case "load":
      return change(
        state,
        { ...poster, paper: action.paper, items: action.items },
        null,
      );
    case "clear":
      if (!poster.items.length) return state;
      return change(state, { ...poster, items: [] }, null);
    case "format":
      if (action.format === poster.format) return state;
      return change(state, { ...poster, format: action.format }, null);
    case "paper":
      if (action.paper === poster.paper) return state;
      // The first paper is the default arriving, not a change to undo.
      if (poster.paper === null) {
        return { ...state, poster: { ...poster, paper: action.paper } };
      }
      return change(state, { ...poster, paper: action.paper }, "paper");
    case "image":
      if (action.image === poster.image) return state;
      return change(state, { ...poster, image: action.image }, null);
    case "undo": {
      const previous = state.history.at(-1);
      if (!previous) return state;
      return {
        poster: previous,
        history: state.history.slice(0, -1),
        merging: null,
      };
    }
  }
}

export const INITIAL_STATE: State = {
  poster: { format: "a4", paper: null, image: null, items: [] },
  history: [],
  merging: null,
};
