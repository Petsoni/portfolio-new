"use client";

import React, { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { Compass, Download, Plus, RotateCw, Trash2, Undo2 } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { Button, IconButton } from "./Button";
import BackLink from "@/app/components/BackLink";
import SoundToggle from "@/app/components/SoundToggle";
import ThemeToggle from "@/app/components/ThemeToggle";
import { playgroundItems } from "@/lib/playground";
import { sourceUrl } from "@/lib/profile";
import Slider from "./Slider";
import VariantSwitcher from "./VariantSwitcher";
import {
  FRAME,
  cellPath,
  cellRows,
  cursorCell,
  getTiling,
  inFrame,
  meltedCell,
  meltedPath,
  meltJoints,
  moveCursor,
  resample,
  shapeGlyph,
  type Joint,
  type Painting,
  type Point,
  type Shape,
  type Tiling,
} from "./grid-geometry";
import { useGridRelief } from "./useGridRelief";
import {
  meltStep,
  playClear,
  playDensity,
  playDownload,
  playErase,
  playMelt,
  playPaint,
  playRelief,
  playShape,
  playSwatch,
  playTool,
  playTurn,
  playTurnBack,
  playUndo,
  reliefStep,
  type PaintVoice,
} from "./grid-paint-sounds";
import "./GridPaint.scss";

type Density = "coarse" | "medium" | "fine";
type Tool = "brush" | "eraser";

// Cells across the square grid at each density. The other shapes keep the
// square cell's area, so a density is the same grain in every shape.
const ACROSS: Record<Density, number> = { coarse: 8, medium: 16, fine: 32 };

// The shape glyphs: one tile drawn in a 24-unit box with 3 units of air
// round it, at the size and stroke of the site's 16px Lucide icons.
const GLYPH_SIZE = 16;
const GLYPH_BOX = 24;
const GLYPH_INSET = 3;
const GLYPH_STROKE = 2;

function ShapeGlyph({ shape }: { shape: Shape }) {
  return (
    <svg
      width={GLYPH_SIZE}
      height={GLYPH_SIZE}
      viewBox={`${-GLYPH_INSET} ${-GLYPH_INSET} ${GLYPH_BOX} ${GLYPH_BOX}`}
      aria-hidden="true"
      focusable="false"
    >
      <polygon
        points={shapeGlyph(shape, GLYPH_BOX - 2 * GLYPH_INSET)}
        fill="none"
        stroke="currentColor"
        strokeWidth={GLYPH_STROKE}
        strokeLinejoin="round"
      />
    </svg>
  );
}

const SHAPE_OPTIONS: { value: Shape; label: string; icon: React.ReactNode }[] =
  (
    [
      ["square", "Square"],
      ["hexagon", "Hexagon"],
      ["triangle", "Triangle"],
      ["diamond", "Diamond"],
    ] as const
  ).map(([value, label]) => ({
    value,
    label,
    icon: <ShapeGlyph shape={value} />,
  }));

const DENSITY_OPTIONS: { value: Density; label: string }[] = [
  { value: "coarse", label: "Coarse" },
  { value: "medium", label: "Medium" },
  { value: "fine", label: "Fine" },
];

const TOOL_OPTIONS: { value: Tool; label: string }[] = [
  { value: "brush", label: "Brush" },
  { value: "eraser", label: "Eraser" },
];

// The swatches; each color is the --paint-<id> token.
const SWATCHES = [
  { id: "ink", label: "Ink" },
  { id: "chalk", label: "Chalk" },
  { id: "red", label: "Red" },
  { id: "ember", label: "Ember" },
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "pink", label: "Pink" },
] as const;

type SwatchId = (typeof SWATCHES)[number]["id"] | "custom";
type Palette = Record<SwatchId, string>;

const paintToken = (id: SwatchId) => `--paint-${id}`;

const item = playgroundItems.find((entry) => entry.id === "grid-paint")!;
const source = sourceUrl("app/components/playground/GridPaint.tsx");

/**
 * The swatch tokens as #rrggbb: what a cell is painted with, what the PNG
 * is drawn with, and the only form the native color input takes. A
 * canvas normalises any CSS color the build may have shortened.
 */
function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const context = document.createElement("canvas").getContext("2d")!;
  const ids: SwatchId[] = [...SWATCHES.map((swatch) => swatch.id), "custom"];
  return Object.fromEntries(
    ids.map((id) => {
      context.fillStyle = style.getPropertyValue(paintToken(id)).trim();
      return [id, context.fillStyle];
    }),
  ) as Palette;
}

// --- Painting state: the grid, the picture, and the undo history. --------

interface Grid {
  shape: Shape;
  density: Density;
}

interface Snapshot {
  grid: Grid;
  painting: Painting;
}

interface State extends Snapshot {
  history: Snapshot[];
  /** The picture as a stroke found it, kept for undo until it ends. */
  strokeBase: Snapshot | null;
}

type Action =
  | { type: "stroke-start" }
  | { type: "stroke"; keys: string[]; color: string | null }
  | { type: "stroke-end" }
  | { type: "grid"; grid: Grid }
  | { type: "clear" }
  | { type: "undo" };

const HISTORY_LIMIT = 50;

const tilingOf = (grid: Grid) => getTiling(grid.shape, ACROSS[grid.density]);
const isEmpty = (painting: Painting) => Object.keys(painting).length === 0;
const remember = (history: Snapshot[], snapshot: Snapshot) =>
  [...history, snapshot].slice(-HISTORY_LIMIT);

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "stroke-start":
      return {
        ...state,
        strokeBase: { grid: state.grid, painting: state.painting },
      };
    case "stroke": {
      // A new picture only if a cell actually changes, so a stroke that
      // changes nothing leaves nothing to undo.
      let next: Record<string, string> | null = null;
      for (const key of action.keys) {
        const current = (next ?? state.painting)[key];
        if (action.color ? current === action.color : current === undefined) {
          continue;
        }
        next ??= { ...state.painting };
        if (action.color) next[key] = action.color;
        else delete next[key];
      }
      return next ? { ...state, painting: next } : state;
    }
    case "stroke-end": {
      const base = state.strokeBase;
      if (!base) return state;
      return {
        ...state,
        strokeBase: null,
        history:
          base.painting === state.painting
            ? state.history
            : remember(state.history, base),
      };
    }
    case "grid": {
      const { grid } = action;
      if (
        grid.shape === state.grid.shape &&
        grid.density === state.grid.density
      ) {
        return state;
      }
      // The picture moves into the new grid; undo brings both back.
      if (isEmpty(state.painting)) return { ...state, grid };
      return {
        ...state,
        grid,
        painting: resample(state.painting, tilingOf(state.grid), tilingOf(grid)),
        history: remember(state.history, {
          grid: state.grid,
          painting: state.painting,
        }),
      };
    }
    case "clear":
      if (isEmpty(state.painting)) return state;
      return {
        ...state,
        painting: {},
        history: remember(state.history, {
          grid: state.grid,
          painting: state.painting,
        }),
      };
    case "undo": {
      const previous = state.history.at(-1);
      if (!previous) return state;
      return { ...state, ...previous, history: state.history.slice(0, -1) };
    }
  }
}

const INITIAL_STATE: State = {
  grid: { shape: "square", density: "medium" },
  painting: {},
  history: [],
  strokeBase: null,
};

// --- Melt: each colour's cells as one soft shape. -------------------------

/**
 * A painting melted, in the pieces it draws with: each cell's lone shape,
 * over the joints where cells of a colour meet.
 */
interface Melted {
  joints: Joint[];
  cells: [fill: string, path: string][];
}

function meltedOf(tiling: Tiling, painting: Painting, melt: number): Melted {
  return {
    joints: meltJoints(tiling, painting, melt),
    cells: Object.entries(painting).flatMap(([key, fill]) => {
      const cell = tiling.cell(key);
      return cell ? [[fill, meltedCell(tiling, cell, melt)] as [string, string]] : [];
    }),
  };
}

/**
 * Melted pieces in the order they draw: every colour's fillets first, so
 * one reaching into another colour's corner shows only where that colour
 * has none, then the joints' fills, then the cells.
 */
function meltedLayers({ joints, cells }: Melted): [fill: string, path: string][] {
  return [
    ...joints.flatMap(({ color, fillet }) =>
      fillet ? [[color, fillet] as [string, string]] : [],
    ),
    ...joints.map(({ color, fill }) => [color, fill] as [string, string]),
    ...cells,
  ];
}

/**
 * The joints on the frame, and how they got there. Paint that lands grows
 * the joints it makes; paint rubbed off takes its joints with it at once,
 * as a melted shape splits in one go.
 */
interface JointsShown {
  /** The painting's joints, as last drawn. */
  joints: Joint[];
  gridId: string;
  /**
   * A joint a cell joined, so a bigger one replaced it (its run of cells
   * grew): held under the new one until that has grown in over it.
   */
  held: { joint: Joint; under: string }[];
  /**
   * A joint that replaced a bigger one, a cell having left its run: there
   * at once, as the shape it is left with.
   */
  sudden: Set<string>;
}

// A joint's key is "colour|vertex|cells": where it is, and what it joins.
const siteOf = ({ key }: Joint) => key.slice(0, key.lastIndexOf("|"));
const cellsOf = ({ key }: Joint) => key.slice(key.lastIndexOf("|") + 1).split(" ");
const within = (inner: Joint, outer: Joint) => {
  const cells = new Set(cellsOf(outer));
  return siteOf(inner) === siteOf(outer) && cellsOf(inner).every((key) => cells.has(key));
};

function nextJointsShown(
  shown: JointsShown,
  joints: Joint[],
  gridId: string,
  animate: boolean,
): JointsShown {
  if (!animate || gridId !== shown.gridId) {
    return { joints, gridId, held: [], sudden: new Set() };
  }
  const present = new Set(joints.map(({ key }) => key));
  const before = new Set(shown.joints.map(({ key }) => key));
  const added = joints.filter(({ key }) => !before.has(key));
  // Held joints stay only while what they're held under is still coming in.
  const held = shown.held.filter(
    ({ joint, under }) => present.has(under) && !present.has(joint.key),
  );
  const sudden = new Set([...shown.sudden].filter((key) => present.has(key)));
  for (const old of shown.joints) {
    if (present.has(old.key)) continue;
    const grown = added.find((joint) => within(old, joint));
    if (grown) {
      held.push({ joint: old, under: grown.key });
      continue;
    }
    const shrunk = added.find((joint) => within(joint, old));
    if (shrunk) sudden.add(shrunk.key);
  }
  return { joints, gridId, held, sudden };
}

// --- Clearing: the paint evaporates. --------------------------------------

/** A cleared picture, drawn evaporating until its last colour is gone. */
interface Clearing {
  id: number;
  /** The picture cleared: an undo that brings it back stops it. */
  painting: Painting;
  /**
   * Its painted cells, row by row from the top: one path per colour in a
   * row, so even a full fine grid is a few hundred paths, and the faint
   * lines between them (`joints`, each with the lower of its two cells), so
   * they go with the colour rather than before it. A row goes `at` of the
   * sweep after the top one: how far below it it sits, as a share of the
   * frame, so the sweep travels at one speed at every density.
   */
  rows: { at: number; patches: [fill: string, path: string][]; joints: string }[];
  /**
   * Melted, the picture is soft shapes rather than cells: it is drawn
   * once, as `shapes`, and each band shows the part of it over one
   * row of cells, on that row's beat. The colour fades where it is, since
   * a band rising would tear the shape at its edges. `rows` is then empty.
   */
  melted?: {
    shapes: [fill: string, path: string][];
    bands: { at: number; path: string }[];
  };
}

function clearingOf(
  id: number,
  tiling: Tiling,
  painting: Painting,
  melt: number,
): Clearing {
  if (melt) return meltedClearingOf(id, tiling, painting, melt);
  const rows = cellRows(tiling)
    .map((row) => row.filter((cell) => painting[cell.key]))
    .filter((row) => row.length);
  const rowOf = new Map(
    rows.flatMap((row, index) => row.map((cell) => [cell.key, index] as const)),
  );
  const joints = rows.map(() => "");
  for (const { path, cells } of tiling.edges) {
    if (cells.length === 2 && cells.every((key) => rowOf.has(key))) {
      joints[Math.max(...cells.map((key) => rowOf.get(key)!))] += path;
    }
  }
  const top = rows[0]?.[0].center[1] ?? 0;
  return {
    id,
    painting,
    rows: rows.map((row, index) => {
      const patches = new Map<string, string>();
      for (const cell of row) {
        const fill = painting[cell.key];
        patches.set(fill, (patches.get(fill) ?? "") + cellPath(cell));
      }
      return {
        at: (row[0].center[1] - top) / FRAME,
        patches: [...patches],
        joints: joints[index],
      };
    }),
  };
}

function meltedClearingOf(
  id: number,
  tiling: Tiling,
  painting: Painting,
  melt: number,
): Clearing {
  // A melted shape reaches past its cells by at most a corner's cut, so
  // the rows it covers are those within that of a painted cell.
  const reach = (melt * tiling.side) / 2;
  const ys = Object.keys(painting).flatMap(
    (key) => tiling.cell(key)?.points.map(([, y]) => y) ?? [],
  );
  const low = Math.min(...ys) - reach;
  const high = Math.max(...ys) + reach;
  const rows = cellRows(tiling).filter((row) => {
    const rowYs = row.flatMap((cell) => cell.points.map(([, y]) => y));
    return Math.min(...rowYs) < high && Math.max(...rowYs) > low;
  });
  const top = rows[0]?.[0].center[1] ?? 0;
  return {
    id,
    painting,
    rows: [],
    melted: {
      shapes: meltedLayers(meltedOf(tiling, painting, melt)),
      bands: rows.map((row) => ({
        at: (row[0].center[1] - top) / FRAME,
        path: row.map(cellPath).join(""),
      })),
    },
  };
}

// --- Input. ---------------------------------------------------------------

// PointerEvent.button: the primary button paints with the tool; the
// secondary button and a pen's eraser end always erase.
const BUTTON_PRIMARY = 0;
const BUTTON_SECONDARY = 2;
const BUTTON_PEN_ERASER = 5;

const ARROWS: Record<string, Point> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

// The PNG: the frame at twice its viewBox size, the background left clear.
const EXPORT_SCALE = 2;
const EXPORT_NAME = "grid-paint.png";
// Each cell is also stroked in its own color, this wide in viewBox units,
// so neighbours overlap a hair and no seam shows between them.
const EXPORT_SEAM = 1;
// The object URL outlives the click: Safari reads it after the click
// returns. FileSaver.js waits this long too.
const REVOKE_AFTER_MS = 40_000;

function downloadPng(
  tiling: Tiling,
  painting: Painting,
  melt: number,
  /** Draws the picture instead, at the export's scale: the relief view. */
  drawInstead?: (context: CanvasRenderingContext2D, scale: number) => void,
) {
  const canvas = document.createElement("canvas");
  canvas.width = FRAME * EXPORT_SCALE;
  canvas.height = FRAME * EXPORT_SCALE;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(EXPORT_SCALE, EXPORT_SCALE);
  context.lineJoin = "round";
  context.lineWidth = EXPORT_SEAM;
  if (drawInstead) {
    drawInstead(context, EXPORT_SCALE);
  } else if (melt) {
    // The pieces in the order the frame draws them, stroked like the
    // cells; a canvas path takes the SVG path as it is.
    for (const [color, path] of meltedLayers(meltedOf(tiling, painting, melt))) {
      const shape = new Path2D(path);
      context.fillStyle = color;
      context.strokeStyle = color;
      context.fill(shape);
      context.stroke(shape);
    }
  } else {
    for (const [key, color] of Object.entries(painting)) {
      const cell = tiling.cell(key);
      if (!cell) continue;
      context.beginPath();
      cell.points.forEach(([x, y], index) =>
        index ? context.lineTo(x, y) : context.moveTo(x, y),
      );
      context.closePath();
      context.fillStyle = color;
      context.strokeStyle = color;
      context.fill();
      context.stroke();
    }
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = EXPORT_NAME;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
  }, "image/png");
}

/**
 * Grid Paint: a frame tiled in squares, hexagons, triangles or diamonds,
 * painted a cell at a time by dragging across it, with the grid, the
 * paint and the tools in a panel on its right. Melt draws each colour's
 * cells as one soft shape: outer corners round off, inner ones fill in,
 * and a lone cell becomes a dot.
 */
function GridPaint() {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const [tool, setTool] = useState<Tool>("brush");
  // Blue clears 3:1 on both themes' canvases, so the first stroke shows
  // whichever the visitor is in.
  const [swatch, setSwatch] = useState<SwatchId>("blue");
  const [customColor, setCustomColor] = useState<string | null>(null);
  const [palette, setPalette] = useState<Palette | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [clearings, setClearings] = useState<Clearing[]>([]);
  const clearCount = useRef(0);
  // How far each colour's cells melt into one shape: 0 is sharp cells, 1
  // cuts every corner back half a side.
  const [melt, setMelt] = useState(0);
  const melted = melt > 0;
  // The melt's last tenth, so the slider drips once as it passes each.
  const meltTenth = useRef(0);
  // The relief's, so it knocks once as it passes each.
  const reliefTenth = useRef(0);
  // Whether the frame has keyboard focus, for the relief to draw the cursor.
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const reducedMotion = useReducedMotion();

  const frameRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const customRef = useRef<HTMLInputElement>(null);
  const stroke = useRef<{
    id: number;
    color: string | null;
    last: Point;
  } | null>(null);
  const hintId = useId();
  const titleId = useId();
  const swatchName = useId();
  // A melted clearing's shapes and bands are referenced by id; React's ids
  // carry characters a url(#…) reference would have to escape.
  const clearingIds = `grid-paint-clearing-${useId().replace(/[^\w-]/g, "")}`;

  const tiling = tilingOf(state.grid);
  const empty = isEmpty(state.painting);
  const color =
    palette &&
    (swatch === "custom" ? (customColor ?? palette.custom) : palette[swatch]);
  // What the brush lays down: a color, or nothing for the eraser.
  const paint = tool === "eraser" ? null : color;

  // The tokens resolve once the page is styled; the color input then
  // opens on the custom swatch's first color.
  useEffect(() => {
    const resolved = readPalette(frameRef.current!);
    setPalette(resolved);
    if (customRef.current) customRef.current.value = resolved.custom;
  }, []);

  // The keyboard cursor starts on the cell in the middle of the frame.
  const cursorPoint =
    cursor ?? tiling.cell(tiling.hit(FRAME / 2, FRAME / 2))!.anchor;
  const cursorKey = cursorCell(tiling, cursorPoint);

  // Relief: each colour at its own height, on a board that tips and turns.
  const heightOrder = useMemo(
    () => (palette ? [...SWATCHES.map(({ id }) => palette[id]), palette.custom] : []),
    [palette],
  );
  const relief = useGridRelief({
    frame: frameRef,
    tiling,
    painting: state.painting,
    melt,
    order: heightOrder,
    hover,
    paint,
    cursor: cursorKey,
    showCursor: keyboardFocus,
  });
  // How paint sounds landing: as a block in relief, else wet or crisp.
  const voice: PaintVoice = relief.shown ? "knock" : melted ? "bloop" : "stamp";

  const describe = (point: Point, painted: boolean) => {
    const column = Math.floor(Math.max(0, point[0]) / tiling.step[0]) + 1;
    const row = Math.floor(Math.max(0, point[1]) / tiling.step[1]) + 1;
    return `Column ${column}, row ${row}${painted ? ", painted" : ""}`;
  };

  // --- Pointer: a stroke paints every cell the pointer crosses. ----------

  const toFrame = (event: { clientX: number; clientY: number }): Point => {
    const rect = svgRef.current!.getBoundingClientRect();
    return [
      ((event.clientX - rect.left) / rect.width) * FRAME,
      ((event.clientY - rect.top) / rect.height) * FRAME,
    ];
  };

  // The cells under a segment, sampled finely enough to skip none, so a
  // fast drag leaves an unbroken line.
  const cellsAlong = (from: Point, to: Point, into: Set<string>) => {
    const distance = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const samples = Math.max(1, Math.ceil(distance / tiling.sampleGap));
    for (let index = 0; index <= samples; index++) {
      const x = from[0] + ((to[0] - from[0]) * index) / samples;
      const y = from[1] + ((to[1] - from[1]) * index) / samples;
      if (inFrame(x, y)) into.add(tiling.hit(x, y));
    }
  };

  // A stroke sounds once for the cells it actually changes, at the last of
  // them: paint lands as a note, the eraser scrubs.
  const soundStroke = (keys: string[], color: string | null) => {
    const changed = keys.filter((key) =>
      color ? state.painting[key] !== color : key in state.painting,
    );
    const last = changed.at(-1);
    if (!last) return;
    const at = tiling.cell(last)!.center;
    if (color) playPaint(at, voice, relief.heightShare(color));
    else playErase(at);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (stroke.current || !palette) return;
    const erases =
      event.button === BUTTON_SECONDARY || event.button === BUTTON_PEN_ERASER;
    if (event.button !== BUTTON_PRIMARY && !erases) return;
    // The press focuses the frame the browser's own way (as a mouse focus,
    // so no keyboard cursor shows), and the undo shortcut works at once.
    frameRef.current!.setPointerCapture(event.pointerId);

    const point = toFrame(event);
    const strokeColor = erases ? null : paint;
    stroke.current = { id: event.pointerId, color: strokeColor, last: point };
    setHover(null);

    const keys = new Set<string>();
    if (relief.shown) relief.cellsAlong(point, point, keys);
    else cellsAlong(point, point, keys);
    const first = keys.values().next().value;
    if (first) setCursor(tiling.cell(first)!.anchor);
    soundStroke([...keys], strokeColor);
    dispatch({ type: "stroke-start" });
    dispatch({ type: "stroke", keys: [...keys], color: strokeColor });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = stroke.current;
    if (active?.id === event.pointerId) {
      // Every sample the browser took since the last event, not just the
      // latest: curves stay curved at speed.
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
      const keys = new Set<string>();
      for (const sample of samples.length ? samples : [event.nativeEvent]) {
        const point = toFrame(sample);
        if (relief.shown) relief.cellsAlong(active.last, point, keys);
        else cellsAlong(active.last, point, keys);
        active.last = point;
      }
      if (keys.size) {
        soundStroke([...keys], active.color);
        dispatch({ type: "stroke", keys: [...keys], color: active.color });
      }
      return;
    }
    if (event.pointerType === "touch") return;
    const point = toFrame(event);
    if (relief.shown) setHover(relief.pick(point));
    else setHover(inFrame(...point) ? tiling.hit(...point) : null);
  };

  const endStroke = (event: React.PointerEvent<HTMLDivElement>) => {
    if (stroke.current?.id !== event.pointerId) return;
    stroke.current = null;
    dispatch({ type: "stroke-end" });
  };

  // --- Keyboard: a cursor that steps cell to cell. -----------------------

  const applyAt = (point: Point) => {
    if (!palette) return;
    const keys = [cursorCell(tiling, point)];
    soundStroke(keys, paint);
    dispatch({ type: "stroke-start" });
    dispatch({ type: "stroke", keys, color: paint });
    dispatch({ type: "stroke-end" });
  };

  const onFrameKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // A key pressed in a frame focused by the mouse turns its focus into
    // keyboard focus: the relief draws its cursor from then on, as the
    // flat frame's :focus-visible does.
    setKeyboardFocus(event.currentTarget.matches(":focus-visible"));
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const arrow = ARROWS[event.key];
    if (arrow) {
      event.preventDefault();
      // In relief the arrows go the way the turned board shows: each
      // quarter turn of the board turns them back a quarter.
      let direction = arrow;
      const quarters = relief.shown ? ((relief.quarterTurns() % 4) + 4) % 4 : 0;
      for (let turn = 0; turn < quarters; turn++) {
        direction = [direction[1], -direction[0]];
      }
      const next = moveCursor(tiling, cursorPoint, direction);
      setCursor(next);
      if (event.shiftKey) applyAt(next);
      const painted = event.shiftKey
        ? paint !== null
        : Boolean(state.painting[cursorCell(tiling, next)]);
      setAnnouncement(describe(next, painted));
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      setCursor(cursorPoint);
      applyAt(cursorPoint);
      setAnnouncement(paint ? "Painted" : "Erased");
    }
  };

  // --- Panel. ---------------------------------------------------------------

  const changeGrid = (grid: Grid) => {
    const next = tilingOf(grid);
    setHover(null);
    // The cursor stays where it was, on the new grid's cell there.
    if (cursor) setCursor(next.cell(cursorCell(next, cursor))!.anchor);
    // The grid swaps at once, and colour drawn on the old one goes with it.
    setClearings((current) => (current.length ? [] : current));
    if (grid.shape !== state.grid.shape) playShape(grid.shape);
    if (grid.density !== state.grid.density) playDensity(grid.density);
    dispatch({ type: "grid", grid });
  };

  const pick = (id: SwatchId) => {
    if (id !== swatch) {
      const index = SWATCHES.findIndex((entry) => entry.id === id);
      playSwatch(index < 0 ? SWATCHES.length : index);
    }
    setSwatch(id);
    // Picking a color means painting with it.
    setTool("brush");
  };

  // A button whose action leaves it disabled hands focus to the frame, so a
  // keyboard user is not dropped onto the page.
  const handOffFocus = (button: HTMLButtonElement) => {
    if (document.activeElement === button) {
      frameRef.current?.focus({ preventScroll: true });
    }
  };

  const undo = () => {
    const previous = state.history.at(-1);
    if (!previous) return;
    // A cleared picture brought back mid-evaporation lands afresh, not over
    // itself.
    setClearings((current) =>
      current.filter((clearing) => clearing.painting !== previous.painting),
    );
    relief.stopSinking();
    playUndo();
    dispatch({ type: "undo" });
    setAnnouncement("Undone");
  };

  const onUndo = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (state.history.length === 1) handOffFocus(event.currentTarget);
    undo();
  };

  const onClear = (event: React.MouseEvent<HTMLButtonElement>) => {
    handOffFocus(event.currentTarget);
    if (relief.shown) {
      relief.sink(state.painting);
    } else if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const clearing = clearingOf(
        ++clearCount.current,
        tiling,
        state.painting,
        melt,
      );
      if (clearing.rows.length || clearing.melted?.bands.length) {
        setClearings((current) => [...current, clearing]);
      }
    }
    playClear();
    dispatch({ type: "clear" });
    setAnnouncement("Frame cleared");
  };

  const onDownload = () => {
    playDownload();
    downloadPng(
      tiling,
      state.painting,
      melt,
      relief.shown ? relief.drawExport : undefined,
    );
    setAnnouncement(`Downloading ${EXPORT_NAME}`);
  };

  // Cmd/Ctrl+Z anywhere in the tool.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      undo();
    }
  };

  // --- Drawing. -------------------------------------------------------------

  // The painted cells and the grid lines only redraw when they change, not
  // on every hover. The cells' group is keyed by grid, so a picture moved
  // into another grid lands afresh. Melted, a cell is the same element
  // drawn as its lone shape, and sliding the melt back to 0 lands none
  // again.
  const gridId = `${state.grid.shape}-${state.grid.density}`;
  // How each cell landed, fixed when it first appears: stamped onto sharp
  // cells, or swelled onto melted ones with the joints it makes. Fixed, so
  // moving the melt afterwards replays no landing.
  const landings = useRef({ gridId, kinds: new Map<string, "stamp" | "swell">() });
  const cells = useMemo(() => {
    if (landings.current.gridId !== gridId) {
      landings.current = { gridId, kinds: new Map() };
    }
    const { kinds } = landings.current;
    for (const key of kinds.keys()) if (!state.painting[key]) kinds.delete(key);
    return (
      <g key={gridId}>
        {Object.entries(state.painting).map(([key, fill]) => {
          const cell = tiling.cell(key);
          if (!cell) return null;
          let landing = kinds.get(key);
          if (!landing) kinds.set(key, (landing = melt ? "swell" : "stamp"));
          return (
            <path
              key={key}
              className="grid-paint-cell"
              data-landing={landing}
              d={melt ? meltedCell(tiling, cell, melt) : cellPath(cell)}
              fill={fill}
              stroke={melt ? fill : undefined}
            />
          );
        })}
      </g>
    );
  }, [gridId, melt, state.painting, tiling]);

  // Melted, the joints where cells of a colour meet, each growing in from
  // where its cells touch (see nextJointsShown). Not when the picture moved
  // to another grid, or with motion reduced: then they're simply there.
  const joints = useMemo(
    () => (melted ? meltJoints(tiling, state.painting, melt) : []),
    [melted, melt, state.painting, tiling],
  );
  const [shown, setShown] = useState<JointsShown>({
    joints,
    gridId,
    held: [],
    sudden: new Set(),
  });
  if (shown.joints !== joints) {
    setShown(nextJointsShown(shown, joints, gridId, !reducedMotion));
  }
  // A joint grown in releases the ones held under it.
  const grownIn = (key: string) =>
    setShown((current) => ({
      ...current,
      held: current.held.filter(({ under }) => under !== key),
    }));
  const jointLayers = useMemo(() => {
    // In one order by name, so a joint keeps its place in the DOM, and its
    // transition runs on, whatever comes and goes round it.
    const all = [
      ...joints.map((joint) => ({ joint, held: false })),
      ...shown.held.map(({ joint }) => ({ joint, held: true })),
    ].sort((a, b) => (a.joint.key < b.joint.key ? -1 : 1));
    const piece = (
      { joint, held }: (typeof all)[number],
      path: string,
      grows: boolean,
    ) => (
      <path
        key={joint.key}
        className="grid-paint-joint"
        d={path}
        fill={joint.color}
        stroke={joint.color}
        data-sudden={shown.sudden.has(joint.key) || undefined}
        style={{ transformOrigin: `${joint.origin[0]}px ${joint.origin[1]}px` }}
        onTransitionEnd={
          grows && !held
            ? (event) => {
                if (event.propertyName === "transform") grownIn(joint.key);
              }
            : undefined
        }
      />
    );
    return {
      fillets: all.flatMap((entry) =>
        entry.joint.fillet ? [piece(entry, entry.joint.fillet, false)] : [],
      ),
      fills: all.map((entry) => piece(entry, entry.joint.fill, true)),
    };
  }, [joints, shown.held, shown.sudden]);
  // A line between two painted cells is drawn fainter than one with a bare
  // cell beside it, so a painted patch reads as one.
  const lines = useMemo(() => {
    // Melted, the lines go under the paint whole, so a shape reads as one
    // piece.
    if (melted) {
      return (
        <path
          className="grid-paint-lines"
          d={tiling.edges.map(({ path }) => path).join("")}
        />
      );
    }
    let open = "";
    let joined = "";
    for (const { path, cells: sides } of tiling.edges) {
      if (sides.length === 2 && sides.every((key) => state.painting[key])) {
        joined += path;
      } else {
        open += path;
      }
    }
    return (
      <>
        <path className="grid-paint-lines" d={open} />
        <path className="grid-paint-lines grid-paint-lines-joined" d={joined} />
      </>
    );
  }, [melted, state.painting, tiling]);
  // Over the grid lines: they show through as the colour goes, already at
  // the strength the cleared frame draws them.
  const evaporating = useMemo(
    () =>
      clearings.map(({ id, rows, melted: meltedClearing }) => (
        <g
          key={id}
          onAnimationEnd={(event) => {
            // The rows run top to bottom: the last one gone ends it.
            if (event.target === event.currentTarget.lastElementChild) {
              setClearings((current) =>
                current.filter((clearing) => clearing.id !== id),
              );
            }
          }}
        >
          {meltedClearing && (
            <defs>
              <g id={`${clearingIds}-${id}`}>
                {meltedClearing.shapes.map(([fill, path], index) => (
                  <path
                    key={index}
                    className="grid-paint-seam"
                    d={path}
                    fill={fill}
                    stroke={fill}
                  />
                ))}
              </g>
            </defs>
          )}
          {meltedClearing?.bands.map(({ at, path }, index) => {
            const band = `${clearingIds}-${id}-${index}`;
            return (
              <g
                key={index}
                className="grid-paint-evaporate"
                style={{ "--evaporate-at": at } as React.CSSProperties}
              >
                <clipPath id={band}>
                  <path d={path} />
                </clipPath>
                <use href={`#${clearingIds}-${id}`} clipPath={`url(#${band})`} />
              </g>
            );
          })}
          {rows.map(({ at, patches, joints }, index) => (
            <g
              key={index}
              className="grid-paint-evaporate"
              style={{ "--evaporate-at": at } as React.CSSProperties}
            >
              {patches.map(([fill, path]) => (
                <path
                  key={fill}
                  className="grid-paint-evaporate-colour"
                  d={path}
                  fill={fill}
                />
              ))}
              <path
                className="grid-paint-lines grid-paint-lines-joined"
                d={joints}
              />
            </g>
          ))}
        </g>
      )),
    [clearings, clearingIds],
  );
  const hovered = hover ? tiling.cell(hover) : undefined;
  // Melted, the brush previews the shape the cell would make: its colour's
  // cells with it added, faint over the paint, where the same colour hides
  // it and only the change shows.
  const meltedPreview = useMemo(
    () =>
      melted && hover && paint
        ? meltedPath(
            tiling,
            [
              ...Object.keys(state.painting).filter(
                (key) => key !== hover && state.painting[key] === paint,
              ),
              hover,
            ],
            melt,
          )
        : null,
    [melted, melt, hover, paint, state.painting, tiling],
  );

  return (
    <div className="grid-paint" onKeyDown={onKeyDown}>
      {/* --- About: what the board is. --- */}
      <aside
        className="grid-paint-panel enter"
        style={{ "--i": 1 } as React.CSSProperties}
        aria-labelledby={titleId}
      >
        <header className="grid-paint-heading">
          <BackLink href="/#playground" />
          <h1 id={titleId} className="grid-paint-title">
            {item.name}
          </h1>
          <p className="grid-paint-subtitle">{item.meta}</p>
        </header>
        <p className="grid-paint-about">
          A paint frame on a grid. Drag across it and every cell you cross
          fills with color. Pick the cell shape and density, or mix your own
          color; switch grids mid-picture and the painting moves into the new
          cells. Melt joins each color&rsquo;s cells into one soft shape, and
          Relief raises the colors into a landscape you can turn.
        </p>
        {source && (
          <p className="grid-paint-source">
            <a href={source} target="_blank" rel="noreferrer" data-sound="swoosh">
              View source
            </a>
          </p>
        )}
      </aside>

      {/* --- The board. --- */}
      <div className="grid-paint-workspace">
        <div className="grid-paint-stage">
            <div
              ref={frameRef}
              className="grid-paint-frame enter"
              style={{ "--i": 2 } as React.CSSProperties}
              role="application"
              aria-label="Paint frame"
              aria-describedby={hintId}
              tabIndex={0}
              data-tool={tool}
              data-relief={relief.shown || undefined}
              onFocus={(event) =>
                setKeyboardFocus(event.currentTarget.matches(":focus-visible"))
              }
              onBlur={() => setKeyboardFocus(false)}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endStroke}
              onPointerCancel={endStroke}
              onLostPointerCapture={endStroke}
              onPointerLeave={() => setHover(null)}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={onFrameKeyDown}
            >
              <svg
                ref={svgRef}
                viewBox={`0 0 ${FRAME} ${FRAME}`}
                aria-hidden="true"
                focusable="false"
              >
                {melted && lines}
                <g>{jointLayers.fillets}</g>
                <g>{jointLayers.fills}</g>
                {cells}
                {!melted && lines}
                {evaporating}
                {meltedPreview ? (
                  <path
                    className="grid-paint-preview"
                    d={meltedPreview}
                    fill={paint ?? undefined}
                  />
                ) : (
                  hovered && (
                    <polygon
                      className="grid-paint-preview"
                      points={hovered.svgPoints}
                      fill={paint ?? undefined}
                    />
                  )
                )}
                <polygon
                  className="grid-paint-cursor"
                  points={tiling.cell(cursorKey)!.svgPoints}
                />
              </svg>
              <canvas
                ref={relief.canvasRef}
                className="grid-paint-relief"
                aria-hidden="true"
              />
            </div>
        </div>
      </div>

      {/* --- Inspector: everything that acts on the board. --- */}
      <aside
        className="grid-paint-panel grid-paint-inspector enter"
        style={{ "--i": 3 } as React.CSSProperties}
        aria-label="Grid Paint settings"
      >
        <div className="grid-paint-settings">
          <IconButton
            variant="ghost"
            icon={Undo2}
            aria-label="Undo"
            className="grid-paint-undo"
            disabled={!state.history.length}
            data-sound="none"
            onClick={onUndo}
          />
          <SoundToggle />
          <ThemeToggle />
        </div>

        <Section title="Grid">
          <VariantSwitcher
            label="Cell shape"
            options={SHAPE_OPTIONS}
            sound="none"
            value={state.grid.shape}
            onChange={(shape) => changeGrid({ ...state.grid, shape })}
          />
          <VariantSwitcher
            label="Density"
            options={DENSITY_OPTIONS}
            sound="none"
            value={state.grid.density}
            onChange={(density) => changeGrid({ ...state.grid, density })}
          />
        </Section>

        <Section title="Paint">
          <VariantSwitcher
            label="Tool"
            options={TOOL_OPTIONS}
            sound="none"
            value={tool}
            onChange={(next) => {
              playTool(next, voice);
              setTool(next);
            }}
          />
        <fieldset className="grid-paint-swatches">
          <legend className="sr-only">Color</legend>
          {SWATCHES.map(({ id, label }) => (
            <label key={id} className="grid-paint-swatch">
              <input
                type="radio"
                name={swatchName}
                value={id}
                checked={swatch === id}
                onChange={() => pick(id)}
                className="grid-paint-swatch-input"
              />
              <span
                className="grid-paint-swatch-dot"
                style={{ background: `var(${paintToken(id)})` }}
              />
              <span className="sr-only">{label}</span>
            </label>
          ))}
          <label
            className="grid-paint-swatch"
            data-selected={swatch === "custom" || undefined}
          >
            <input
              ref={customRef}
              type="color"
              className="grid-paint-swatch-input"
              onClick={() => pick("custom")}
              onChange={(event) => {
                setCustomColor(event.target.value);
                pick("custom");
              }}
            />
            <span
              className="grid-paint-swatch-dot"
              style={{
                background: customColor ?? `var(${paintToken("custom")})`,
              }}
            >
              <span className="grid-paint-swatch-badge">
                <Plus aria-hidden="true" />
              </span>
            </span>
            <span className="sr-only">Custom color</span>
          </label>
        </fieldset>
        </Section>

        <Section title="Melt">
          <Slider
            label="Melt"
            value={melt * 100}
            onChange={(percent) => {
              const next = Math.round(percent) / 100;
              const tenth = meltStep(next);
              if (tenth !== meltTenth.current) playMelt(tenth);
              meltTenth.current = tenth;
              setMelt(next);
            }}
            celebrate={false}
            readout="end"
          />
        </Section>

        <Section
          title="Relief"
          action={
            <div className="grid-paint-section-tools">
              <IconButton
                variant="ghost"
                icon={Compass}
                aria-label="Turn the board back"
                disabled={!relief.relief || !relief.turned}
                data-sound="none"
                onClick={(event) => {
                  handOffFocus(event.currentTarget);
                  playTurnBack();
                  relief.resetTurn();
                }}
              />
              <IconButton
                variant="ghost"
                icon={RotateCw}
                aria-label="Turn the board"
                disabled={!relief.relief}
                data-sound="none"
                onClick={() => {
                  playTurn();
                  relief.turn();
                }}
              />
            </div>
          }
        >
          <Slider
            label="Relief"
            value={relief.relief * 100}
            onChange={(percent) => {
              const next = Math.round(percent) / 100;
              const tenth = reliefStep(next);
              if (tenth !== reliefTenth.current) playRelief(tenth);
              reliefTenth.current = tenth;
              relief.setRelief(next);
            }}
            celebrate={false}
            readout="end"
          />
        </Section>

        <div className="grid-paint-actions">
          <Button
            variant="ghost"
            icon={Trash2}
            disabled={empty}
            data-sound="none"
            onClick={onClear}
          >
            Clear
          </Button>
          <Button
            variant="solid"
            icon={Download}
            className="grid-paint-download"
            disabled={empty}
            data-sound="none"
            onClick={onDownload}
          >
            Download PNG
          </Button>
        </div>
      </aside>

      <p id={hintId} className="sr-only">
        Drag to paint; drag with the right button to erase. With the
        keyboard, the arrow keys move the cursor, Space or Enter paints the
        cell under it, Shift with an arrow paints as it moves, and Command
        or Control Z undoes.
      </p>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

/** A titled group of the inspector, with room for a control by its title. */
function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  const heading = (
    <h2 id={id} className="grid-paint-legend">
      {title}
    </h2>
  );
  return (
    <section className="grid-paint-section" aria-labelledby={id}>
      {action ? (
        <div className="grid-paint-section-head">
          {heading}
          {action}
        </div>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}

export default GridPaint;
