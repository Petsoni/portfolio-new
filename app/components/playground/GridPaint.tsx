"use client";

import React, { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { Download, Plus, Trash2, Undo2 } from "lucide-react";
import { Button } from "./Button";
import ShowcaseStage from "./ShowcaseStage";
import VariantSwitcher from "./VariantSwitcher";
import {
  FRAME,
  cellHalves,
  cellRows,
  cursorCell,
  getTiling,
  inFrame,
  moveCursor,
  resample,
  shapeGlyph,
  type Painting,
  type Point,
  type Shape,
  type Tiling,
} from "./grid-geometry";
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

// --- Clearing: every cell flips, like a flip clock. ----------------------

/** A cleared frame, drawn flipping until its last row has landed. */
interface Flip {
  id: number;
  /** The picture cleared: an undo that brings it back stops the flip. */
  painting: Painting;
  /** How many rows, from the top, have landed. */
  landed: number;
  /**
   * Every cell, cut in halves, in rows top to bottom. A row's cells flip
   * as one, so each part is one path: the falling top halves and the paint
   * under them one per color (`undefined` for the bare cells), the landing
   * backs one for all, and the shade on each, `tops` and `land`, too;
   * `painted` keys its painted cells. A row flips `at` of the sweep after
   * the top one: how far below it it sits, as a share of the frame, so the
   * flip travels at one speed at every density.
   */
  rows: {
    at: number;
    painted: string[];
    falls: [fill: string | undefined, path: string][];
    under: [fill: string, path: string][];
    tops: string;
    land: string;
  }[];
}

function flipOf(id: number, tiling: Tiling, painting: Painting): Flip {
  const rows = cellRows(tiling);
  const top = rows[0][0].center[1];
  return {
    id,
    painting,
    landed: 0,
    rows: rows.map((cells) => {
      const falls = new Map<string | undefined, string>();
      const under = new Map<string, string>();
      const painted: string[] = [];
      let tops = "";
      let land = "";
      for (const cell of cells) {
        const halves = cellHalves(cell);
        const fill = painting[cell.key];
        falls.set(fill, (falls.get(fill) ?? "") + halves.top);
        if (fill) {
          under.set(fill, (under.get(fill) ?? "") + halves.bottom);
          painted.push(cell.key);
        }
        tops += halves.top;
        land += halves.bottom;
      }
      return {
        at: (cells[0].center[1] - top) / FRAME,
        painted,
        falls: [...falls],
        under: [...under],
        tops,
        land,
      };
    }),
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

function downloadPng(tiling: Tiling, painting: Painting) {
  const canvas = document.createElement("canvas");
  canvas.width = FRAME * EXPORT_SCALE;
  canvas.height = FRAME * EXPORT_SCALE;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(EXPORT_SCALE, EXPORT_SCALE);
  context.lineJoin = "round";
  context.lineWidth = EXPORT_SEAM;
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
 * paint and the tools in a panel on its right.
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
  const [flips, setFlips] = useState<Flip[]>([]);
  const flipCount = useRef(0);

  const frameRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const customRef = useRef<HTMLInputElement>(null);
  const stroke = useRef<{
    id: number;
    color: string | null;
    last: Point;
  } | null>(null);
  const hintId = useId();
  const swatchName = useId();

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
    if (inFrame(...point)) setCursor(tiling.cell(tiling.hit(...point))!.anchor);

    const keys = new Set<string>();
    cellsAlong(point, point, keys);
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
        cellsAlong(active.last, point, keys);
        active.last = point;
      }
      if (keys.size) {
        dispatch({ type: "stroke", keys: [...keys], color: active.color });
      }
      return;
    }
    if (event.pointerType === "touch") return;
    const point = toFrame(event);
    setHover(inFrame(...point) ? tiling.hit(...point) : null);
  };

  const endStroke = (event: React.PointerEvent<HTMLDivElement>) => {
    if (stroke.current?.id !== event.pointerId) return;
    stroke.current = null;
    dispatch({ type: "stroke-end" });
  };

  // --- Keyboard: a cursor that steps cell to cell. -----------------------

  const applyAt = (point: Point) => {
    if (!palette) return;
    dispatch({ type: "stroke-start" });
    dispatch({
      type: "stroke",
      keys: [cursorCell(tiling, point)],
      color: paint,
    });
    dispatch({ type: "stroke-end" });
  };

  const onFrameKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const direction = ARROWS[event.key];
    if (direction) {
      event.preventDefault();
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
    // The grid swaps at once, and a turn drawn on the old one goes with it.
    setFlips((current) => (current.length ? [] : current));
    dispatch({ type: "grid", grid });
  };

  const pick = (id: SwatchId) => {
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
    // A cleared picture brought back mid-turn lands afresh, not over itself.
    setFlips((current) =>
      current.filter((flip) => flip.painting !== previous.painting),
    );
    dispatch({ type: "undo" });
    setAnnouncement("Undone");
  };

  const onUndo = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (state.history.length === 1) handOffFocus(event.currentTarget);
    undo();
  };

  const onClear = (event: React.MouseEvent<HTMLButtonElement>) => {
    handOffFocus(event.currentTarget);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const flip = flipOf(++flipCount.current, tiling, state.painting);
      setFlips((current) => [...current, flip]);
    }
    dispatch({ type: "clear" });
    setAnnouncement("Frame cleared");
  };

  const onDownload = () => {
    downloadPng(tiling, state.painting);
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
  // into another grid lands afresh.
  const gridId = `${state.grid.shape}-${state.grid.density}`;
  const cells = useMemo(
    () => (
      <g key={gridId}>
        {Object.entries(state.painting).map(([key, fill]) => {
          const cell = tiling.cell(key);
          return cell ? (
            <polygon
              key={key}
              className="grid-paint-cell"
              points={cell.svgPoints}
              fill={fill}
            />
          ) : null;
        })}
      </g>
    ),
    [gridId, state.painting, tiling],
  );
  // A line between two painted cells is drawn fainter than one with a bare
  // cell beside it, so a painted patch reads as one. A cleared picture's
  // cells count as painted until their row lands, so its lines hold while
  // it flips.
  const lines = useMemo(() => {
    const turning = new Set(
      flips.flatMap((flip) =>
        flip.rows.slice(flip.landed).flatMap((row) => row.painted),
      ),
    );
    const painted = (key: string) =>
      Boolean(state.painting[key]) || turning.has(key);
    let open = "";
    let joined = "";
    for (const { path, cells: sides } of tiling.edges) {
      if (sides.length === 2 && sides.every(painted)) {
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
  }, [flips, state.painting, tiling]);
  // Under the paint, so a stroke made mid-flip lands on top of it.
  const flipping = useMemo(
    () =>
      flips.map(({ id, rows }) => (
        <g
          key={id}
          onAnimationEnd={(event) => {
            // A row lands as its group's own animation ends (a flap's end
            // is not a landing). The rows run top to bottom, so the last
            // one landed ends the flip.
            const row = Array.from(event.currentTarget.children).indexOf(
              event.target as Element,
            );
            if (row < 0) return;
            setFlips((current) =>
              current.flatMap((flip) => {
                if (flip.id !== id) return [flip];
                if (row === flip.rows.length - 1) return [];
                return [{ ...flip, landed: Math.max(flip.landed, row + 1) }];
              }),
            );
          }}
        >
          {rows.map(({ at, falls, under, tops, land }, index) => (
            <g
              key={index}
              className="grid-paint-flip"
              style={{ "--flip-at": at } as React.CSSProperties}
            >
              {under.map(([fill, path]) => (
                <path
                  key={fill}
                  className="grid-paint-flap-under"
                  d={path}
                  style={{ "--flap-face": fill } as React.CSSProperties}
                />
              ))}
              {falls.map(([fill, path]) => (
                <path
                  key={fill ?? ""}
                  className="grid-paint-flap-fall"
                  d={path}
                  style={{ "--flap-face": fill } as React.CSSProperties}
                />
              ))}
              <path
                className="grid-paint-flap-fall grid-paint-flap-shade"
                d={tops}
              />
              <path className="grid-paint-flap-land" d={land} />
              <path
                className="grid-paint-flap-land grid-paint-flap-shade"
                d={land}
              />
            </g>
          ))}
        </g>
      )),
    [flips],
  );
  const hovered = hover ? tiling.cell(hover) : undefined;

  return (
    <ShowcaseStage align="center">
      <div className="grid-paint" onKeyDown={onKeyDown}>
        <div
          ref={frameRef}
          className="grid-paint-frame"
          role="application"
          aria-label="Paint frame"
          aria-describedby={hintId}
          tabIndex={0}
          data-tool={tool}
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
            {flipping}
            {cells}
            {lines}
            {hovered && (
              <polygon
                className="grid-paint-preview"
                points={hovered.svgPoints}
                fill={paint ?? undefined}
              />
            )}
            <polygon
              className="grid-paint-cursor"
              points={tiling.cell(cursorKey)!.svgPoints}
            />
          </svg>
        </div>
        <p id={hintId} className="sr-only">
          Drag to paint; drag with the right button to erase. With the
          keyboard, the arrow keys move the cursor, Space or Enter paints the
          cell under it, Shift with an arrow paints as it moves, and Command
          or Control Z undoes.
        </p>

        <div className="grid-paint-panel">
          <fieldset className="grid-paint-group">
            <legend className="grid-paint-legend">Grid</legend>
            <VariantSwitcher
              label="Cell shape"
              options={SHAPE_OPTIONS}
              value={state.grid.shape}
              onChange={(shape) => changeGrid({ ...state.grid, shape })}
            />
            <VariantSwitcher
              label="Density"
              options={DENSITY_OPTIONS}
              value={state.grid.density}
              onChange={(density) => changeGrid({ ...state.grid, density })}
            />
          </fieldset>

          <fieldset className="grid-paint-group">
            <legend className="grid-paint-legend">Paint</legend>
            <VariantSwitcher
              label="Tool"
              options={TOOL_OPTIONS}
              value={tool}
              onChange={setTool}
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
          </fieldset>

          <div className="grid-paint-actions">
            <Button
              variant="ghost"
              icon={Undo2}
              disabled={!state.history.length}
              onClick={onUndo}
            >
              Undo
            </Button>
            <Button
              variant="ghost"
              icon={Trash2}
              disabled={empty}
              data-sound="swoosh"
              onClick={onClear}
            >
              Clear
            </Button>
            <Button
              variant="outline"
              icon={Download}
              disabled={empty}
              data-sound="send"
              onClick={onDownload}
            >
              Download PNG
            </Button>
          </div>
        </div>

        <p role="status" className="sr-only">
          {announcement}
        </p>
      </div>
    </ShowcaseStage>
  );
}

export default GridPaint;
