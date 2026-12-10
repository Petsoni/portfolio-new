"use client";

import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Dices,
  Download,
  ImagePlus,
  RotateCcw,
  RotateCw,
  Shuffle,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import BackLink from "@/app/components/BackLink";
import SoundToggle from "@/app/components/SoundToggle";
import ThemeToggle from "@/app/components/ThemeToggle";
import { playHaptic } from "@/app/haptics";
import { playgroundItems } from "@/lib/playground";
import { sourceUrl } from "@/lib/profile";
import { Button, IconButton } from "../Button";
import Slider from "../Slider";
import VariantSwitcher from "../VariantSwitcher";
import { BRUSHES, brushById, strokeWidth } from "./brushes";
import {
  frameOf,
  fromFrame,
  refit,
  toFrame,
  turnAbout,
  wrapAngle,
  type Frame,
} from "./frames";
import { strokePath, type Bounds, type InputPoint } from "./geometry";
import { LAYOUTS, layoutItems, randomLayout, remix } from "./layouts";
import {
  FORMATS,
  INITIAL_STATE,
  formatRatio,
  fromShapeSpace,
  itemAt,
  itemBounds,
  overlaps,
  reducer,
  unionBounds,
  type Draft,
  type InkStyle,
  type Item,
  type ItemChange,
  type PenStyle,
  type PosterImage,
  type ShapeItem,
} from "./model";
import { newSeed } from "./noise";
import {
  PAINTS,
  PAPERS,
  paintToken,
  paperToken,
  readPalette,
  type Palette,
} from "./palette";
import ColorField from "./ColorField";
import { BlendPicker, BrushPicker, type BrushPreviews } from "./Pickers";
import { PosterRenderer } from "./renderer";
import ShapeGlyph from "./ShapeGlyph";
import { SHAPES, shapeLabel, type ShapeKind } from "./shapes";
import "./PosterStudio.scss";

const item = playgroundItems.find((entry) => entry.id === "poster-studio")!;
const SOURCE_PATH = "app/components/playground/poster-studio/PosterStudio.tsx";

type Tool = "draw" | "shape" | "select";
type StrokeDraft = Extract<Draft, { type: "stroke" }>;
type ShapeDraft = Extract<Draft, { type: "shape" }>;

const TOOL_OPTIONS: { value: Tool; label: string }[] = [
  { value: "draw", label: "Draw" },
  { value: "shape", label: "Shape" },
  { value: "select", label: "Select" },
];

// Single keys that pick a tool while the studio has focus.
const TOOL_KEYS: Record<string, Tool> = { d: "draw", s: "shape", v: "select" };

/** Cmd on a Mac, Ctrl elsewhere: held, it lends the Select tool. */
const isCommandKey = (key: string) => key === "Meta" || key === "Control";
const commandHeld = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  event.metaKey || event.ctrlKey;

/** A box that takes typing, where the editing keys are its own. */
const isTextBox = (target: EventTarget | null) =>
  target instanceof HTMLInputElement &&
  (target.type === "text" || target.type === "number");

const SHAPE_OPTIONS = SHAPES.map(({ value, label }) => ({
  value,
  label,
  icon: <ShapeGlyph shape={value} />,
}));

// --- Input tuning. -----------------------------------------------------------

// Pointer smoothing. Each sample moves the pen this share of the way to
// the pointer, which steadies a shaky hand without lagging far behind.
const STREAMLINE = 0.5;
// Points closer together than this (poster widths) add nothing.
const MIN_POINT_GAP = 0.001;
// A pen's pressure eases in at this rate per sample.
const PEN_PRESSURE_EASE = 0.5;
// Without pressure (mouse, finger) speed stands in for it: a slow line is
// heavy, one this fast (poster widths per second) is as light as it gets.
const SPEED_LIGHTEST = 2.5;
const SPEED_PRESSURE_MIN = 0.2;
const SPEED_PRESSURE_START = 0.7;
const SPEED_PRESSURE_EASE = 0.15;

// A click picks an item this close (CSS pixels), and grabs a handle this
// close to its centre. Outside the shape, further from a corner than its
// handle but within ROTATE_REACH_PX, a drag turns the shape instead.
const PICK_SLACK_PX = 6;
const HANDLE_REACH_PX = 12;
const ROTATE_REACH_PX = 32;
// A shape handle's side, in CSS pixels.
const HANDLE_SIZE_PX = 8;
// A drag shorter than this (CSS pixels) is a click: the shape lands at its
// default size, this share of the poster's width.
const CLICK_DRAG_PX = 6;
const DEFAULT_SHAPE_SIZE = 0.3;
// No shape gets narrower than this, in poster widths.
const MIN_SHAPE_SIZE = 0.01;
// While items move, the middle of their box snaps to the poster's centre
// lines when it comes this close, in CSS pixels; Alt moves them freely.
const SNAP_PX = 6;

// A paste lands this far down and right of what was copied (or of the
// last paste), in poster widths, so the copy shows beside the original.
const PASTE_OFFSET = 0.04;

// The turn buttons turn a shape by this many degrees, and a turn by drag
// snaps to steps of it with Shift.
const TURN_STEP = 15;
const DEGREE = Math.PI / 180;

/** −1, 0 or 1: a side of a shape on one axis, or neither. */
type Side = -1 | 0 | 1;

/**
 * Where a selected shape is held, in its own space: a side on each axis.
 * A corner (both sides set) moves two sides at once, an edge (one set)
 * only its own; the sides opposite stay put.
 */
interface Grip {
  kind: "resize" | "rotate";
  x: Side;
  y: Side;
}

// The handles drawn on a selected shape: its corners and its edges.
const GRIPS: [Side, Side][] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
];

// The resize cursors round a half turn, by the direction a grip faces: one
// facing straight across (0°) resizes east–west, and so on round.
const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];

/** The resize cursor for a grip on a shape turned `angle`. */
function resizeCursor(grip: Grip, angle: number) {
  const facing = Math.atan2(grip.y, grip.x) + angle;
  const eighth = Math.round(facing / (Math.PI / 4));
  return RESIZE_CURSORS[((eighth % 4) + 4) % 4];
}

// The turn arrow is drawn for the top-left corner, bulging up and left;
// each other corner turns it on by the difference in their directions.
const TOP_LEFT = Math.atan2(-1, -1);


/** Whole degrees from 0 to 359, for the readout and announcements. */
const degreesOf = (angle: number) =>
  ((Math.round(angle / DEGREE) % 360) + 360) % 360;

// The keyboard pen, and a nudge to a selected item, move this far per
// arrow press, in poster widths; with Shift, the larger step.
const KEY_STEP = 0.02;
const KEY_STEP_LARGE = 0.08;
const ARROWS: Record<string, [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

// The canvas draws at the screen's pixel density, up to this.
const MAX_PIXEL_RATIO = 2;
// Brush previews and layout thumbnails, drawn at these sizes (CSS px).
const PREVIEW_SIZE = { width: 240, height: 60 };
const THUMBNAIL_WIDTH = 120;
// Images larger than this on their long side are scaled down on load.
const IMAGE_MAX_SIDE = 4096;
// A stroke's outline follows every few samples of its path.
const OUTLINE_STEP = 4;

const EXPORT_NAME = "poster.png";
// The object URL outlives the click: Safari reads it after the click
// returns. FileSaver.js waits this long too.
const REVOKE_AFTER_MS = 40_000;

const pixelRatio = () => Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

/** Waits until the browser has painted, so a spinner shows before work. */
const nextPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => window.setTimeout(resolve)),
  );

async function loadImage(file: File): Promise<PosterImage> {
  // Straight alpha: the renderer mixes the image over the paper itself.
  const options: ImageBitmapOptions = { premultiplyAlpha: "none" };
  let bitmap = await createImageBitmap(file, options);
  const scale = IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height);
  if (scale < 1) {
    const resized = await createImageBitmap(bitmap, {
      ...options,
      resizeWidth: Math.round(bitmap.width * scale),
      resizeHeight: Math.round(bitmap.height * scale),
      resizeQuality: "high",
    });
    bitmap.close();
    bitmap = resized;
  }
  return { bitmap, name: file.name };
}

/** A shape's four corners in poster space, clockwise from the top left. */
const cornersOf = (shape: ShapeItem) =>
  (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(([sx, sy]) => fromShapeSpace(shape, (sx * shape.w) / 2, (sy * shape.h) / 2));

/** An item's outline, as an SVG path in poster space. */
function outlineOf(item: Item) {
  if (item.type === "shape") {
    return `${cornersOf(item)
      .map(([x, y], index) => `${index ? "L" : "M"}${x} ${y}`)
      .join("")}Z`;
  }
  const { samples } = strokePath(item.points);
  const points = samples.filter(
    (_, index) => index % OUTLINE_STEP === 0 || index === samples.length - 1,
  );
  // A single tap draws a dot: a zero-length line with round caps.
  if (points.length === 1) {
    return `M${points[0].x + item.dx} ${points[0].y + item.dy}h0`;
  }
  return points
    .map(
      (point, index) =>
        `${index ? "L" : "M"}${point.x + item.dx} ${point.y + item.dy}`,
    )
    .join("");
}

const nameOf = (item: Item) =>
  item.type === "shape"
    ? shapeLabel(item.shape)
    : `${brushById(item.brush).name} stroke`;

/** A panel section, named by its heading. */
function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section className="poster-studio-section" aria-labelledby={id}>
      <h2 id={id} className="poster-studio-legend">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** What the pointer or the keyboard is doing on the poster. */
type Gesture =
  | {
      kind: "draw";
      source: number | "keyboard";
      draft: StrokeDraft;
      /** The smoothed pen position, its pressure, and when it was there. */
      pen: InputPoint & { t: number };
    }
  | { kind: "shape"; source: number; from: [number, number]; draft: ShapeDraft }
  | {
      kind: "move";
      source: number;
      from: [number, number];
      /** The items moving, as they were at the press. */
      items: Item[];
      /** The middle of their box at the press: what snaps to the guides. */
      centre: [number, number];
      /** The item pressed, and whether the press was a plain one. */
      pressed: Item;
      alone: boolean;
      /** Set once the pointer has gone far enough to count as a drag. */
      moved: boolean;
    }
  | {
      kind: "marquee";
      source: number;
      from: [number, number];
      /** The selection before the box, kept when Shift adds to it. */
      base: number[];
    }
  | {
      kind: "resize";
      source: number;
      grip: Grip;
      /** The selection's frame, and its items, as they were at the press. */
      frame: Frame;
      items: Item[];
    }
  | {
      kind: "rotate";
      source: number;
      frame: Frame;
      items: Item[];
      /** The pointer's angle round the frame's centre at the press. */
      from: number;
    };


/**
 * Poster Studio: a full-window poster maker drawn in WebGL. Brushes that
 * answer to pressure, shapes to lay out, and a blend mode on every item;
 * every item stays editable, and layouts give a place to start.
 */
function PosterStudio() {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const { poster } = state;
  const [tool, setTool] = useState<Tool>("draw");
  // While Cmd (Ctrl) is held, the Select tool on loan: `tool` is the one
  // that comes back when it's let go.
  const [lent, setLent] = useState(false);
  const activeTool: Tool = lent ? "select" : tool;
  const [pen, setPen] = useState<PenStyle>({ brush: "strands", size: 50 });
  // Multiply on cream: the first mark looks plain, the second shows what
  // blending does where they cross.
  const [ink, setInk] = useState<Omit<InkStyle, "color"> & { color: string | null }>({
    color: null,
    opacity: 1,
    mode: "multiply",
  });
  const [shapeKind, setShapeKind] = useState<ShapeKind>("circle");
  const [palette, setPalette] = useState<Palette | null>(null);
  const [previews, setPreviews] = useState<BrushPreviews>({});
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  const [supported, setSupported] = useState(true);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [marquee, setMarquee] = useState<Bounds | null>(null);
  // While items move: whether their middle sits on each centre line.
  const [guides, setGuides] = useState<{ x: boolean; y: boolean } | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [overGrip, setOverGrip] = useState<Grip | null>(null);
  // While a selection turns, the angle beside the pointer; while a group
  // resizes or turns, its frame as the gesture has it (the box round the
  // turned items would grow and shrink under the pointer).
  const [readout, setReadout] = useState<string | null>(null);
  const [liveFrame, setLiveFrame] = useState<Frame | null>(null);
  const [preview, setPreview] = useState<InkStyle["mode"] | null>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  const [keyPen, setKeyPen] = useState({ x: 0.5, y: 0, down: false });
  const [dropping, setDropping] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);
  const turnCursorRef = useRef<HTMLSpanElement>(null);
  const angleRef = useRef<HTMLSpanElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const renderer = useRef<PosterRenderer | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const snapped = useRef({ x: false, y: false });
  const itemCount = useRef(0);
  // Copied items, as they were when copied (or last pasted).
  const clipboard = useRef<Item[]>([]);
  const pendingDraw = useRef(0);
  const titleId = useId();
  const hintId = useId();
  const layoutsId = useId();

  const nextId = useCallback(() => ++itemCount.current, []);
  const ratio = formatRatio(poster.format);
  // The selection, bottom to top; the item picked last, whose settings the
  // panel shows; and the one item, when only one is picked (grips are for
  // a single shape).
  const activeIds = activeTool === "select" ? selectedIds : [];
  const selection = poster.items.filter((entry) => activeIds.includes(entry.id));
  const primary =
    selection.find((entry) => entry.id === activeIds.at(-1)) ?? selection.at(-1);
  const selected = selection.length === 1 ? selection[0] : undefined;
  const frame = activeTool === "select" ? (liveFrame ?? frameOf(selection)) : null;
  // A lone shape's frame is the shape itself.
  const ownFrame = selected?.type === "shape";
  const selectedIndex = selected ? poster.items.indexOf(selected) : -1;
  const hovered =
    activeTool === "select" && hoveredId !== null && !activeIds.includes(hoveredId)
      ? poster.items.find((entry) => entry.id === hoveredId)
      : undefined;
  const empty = !poster.items.length;
  const firstStroke = selection.find((entry) => entry.type === "stroke");
  const firstShape = selection.find((entry) => entry.type === "shape");
  // What the panel shows and changes: the selection, or the next item (for
  // the tool picked, not one lent while Cmd is held, so the panel holds
  // still under Cmd+Z).
  const shownInk = primary ?? ink;
  const shownPen = (primary?.type === "stroke" ? primary : firstStroke) ?? pen;
  const shownShape =
    (primary?.type === "shape" ? primary : firstShape)?.shape ?? shapeKind;
  const showPen = selection.length ? Boolean(firstStroke) : tool === "draw";
  const showShape = selection.length ? Boolean(firstShape) : tool === "shape";
  const showInk = selection.length > 0 || tool !== "select";

  // The poster as drawn: with a blend mode under preview on the selection.
  const shown = useMemo(() => {
    const ids = activeTool === "select" ? selectedIds : [];
    if (!preview || !ids.length) return poster;
    return {
      ...poster,
      items: poster.items.map((entry) =>
        ids.includes(entry.id) ? { ...entry, mode: preview } : entry,
      ),
    };
  }, [poster, preview, selectedIds, activeTool]);

  // --- Drawing. -------------------------------------------------------------

  const shownRef = useRef(shown);
  const drawNow = useCallback(() => {
    cancelAnimationFrame(pendingDraw.current);
    pendingDraw.current = 0;
    const active = gesture.current;
    const live =
      active?.kind === "draw" || active?.kind === "shape" ? active.draft : null;
    renderer.current?.draw(shownRef.current, live);
  }, []);
  const requestDraw = useCallback(() => {
    if (!pendingDraw.current) pendingDraw.current = requestAnimationFrame(drawNow);
  }, [drawNow]);

  useEffect(() => {
    shownRef.current = shown;
    requestDraw();
  }, [shown, requestDraw]);

  // The renderer, the palette and the brush previews, once the page is
  // styled; again if the GPU drops the context and gives it back.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const resolved = readPalette(frameRef.current!);
    setPalette(resolved);
    setInk((current) => ({ ...current, color: current.color ?? resolved.paints.ember }));
    dispatch({ type: "paper", paper: resolved.papers.cream });

    const start = () => {
      try {
        renderer.current ??= PosterRenderer.create(canvas);
      } catch (error) {
        console.error(error);
        renderer.current = null;
      }
      const made = renderer.current;
      setSupported(Boolean(made));
      setReady(Boolean(made));
      if (!made) return;
      const density = pixelRatio();
      const width = Math.round(PREVIEW_SIZE.width * density);
      const height = Math.round(PREVIEW_SIZE.height * density);
      setPreviews(
        Object.fromEntries(
          BRUSHES.map(({ id }) => [id, made.previewMask(id, width, height)]),
        ),
      );
      drawNow();
    };
    const onLost = (event: Event) => {
      // Asking for the context back: the browser restores it when it can.
      event.preventDefault();
      renderer.current = null;
      setReady(false);
    };
    start();
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", start);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", start);
      cancelAnimationFrame(pendingDraw.current);
      pendingDraw.current = 0;
      if (renderer.current?.dispose()) renderer.current = null;
    };
  }, [drawNow]);

  // The layouts' thumbnails, in the poster's format.
  useEffect(() => {
    const made = renderer.current;
    if (!ready || !made || !palette) return;
    const width = Math.round(THUMBNAIL_WIDTH * pixelRatio());
    let id = 0;
    setThumbnails(
      Object.fromEntries(
        LAYOUTS.map((layout) => {
          const { paper, items } = layoutItems(layout, palette, ratio, () => ++id);
          const thumbnail = made.thumbnail(
            { format: poster.format, paper, image: null, items },
            width,
          );
          return [layout.id, thumbnail];
        }),
      ),
    );
  }, [ready, palette, poster.format, ratio]);

  // The canvas draws at its size on screen, in device pixels. A resize
  // clears it, so it redraws at once, not a frame later.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const density = pixelRatio();
      const pixelWidth = Math.round(width * density);
      const pixelHeight = Math.round(height * density);
      setFrameWidth(width);
      if (canvas.width === pixelWidth && canvas.height === pixelHeight) return;
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      drawNow();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawNow]);

  // --- Pointer. -------------------------------------------------------------

  const toPoster = (event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: ((event.clientY - rect.top) / rect.height - 0.5) * ratio,
    };
  };

  /** CSS pixels as poster widths. */
  const px = (pixels: number) => (frameWidth ? pixels / frameWidth : 0);

  const pressureOf = (event: PointerEvent, pen: InputPoint & { t: number } | null) => {
    if (event.pointerType === "pen" && event.pressure > 0) {
      return pen ? pen.p + (event.pressure - pen.p) * PEN_PRESSURE_EASE : event.pressure;
    }
    if (!pen) return SPEED_PRESSURE_START;
    const point = toPoster(event);
    const seconds = Math.max(event.timeStamp - pen.t, 1) / 1000;
    const speed = Math.hypot(point.x - pen.x, point.y - pen.y) / seconds;
    const target = Math.max(SPEED_PRESSURE_MIN, 1 - speed / SPEED_LIGHTEST);
    return pen.p + (target - pen.p) * SPEED_PRESSURE_EASE;
  };

  /** The ink for a new item, once the palette has given it a color. */
  const newInk = (): InkStyle | null =>
    ink.color ? { color: ink.color, opacity: ink.opacity, mode: ink.mode } : null;

  /** Starts a stroke at a point, in the panel's settings. */
  const beginStroke = (source: number | "keyboard", point: InputPoint, t: number) => {
    const style = newInk();
    if (!style || !renderer.current) return false;
    gesture.current = {
      kind: "draw",
      source,
      draft: { type: "stroke", ...pen, ...style, seed: newSeed(), points: [point], dx: 0, dy: 0 },
      pen: { ...point, t },
    };
    requestDraw();
    return true;
  };

  /** Ends the stroke in progress, keeping it if it draws anything. */
  const finishStroke = () => {
    const active = gesture.current;
    if (active?.kind !== "draw") return false;
    gesture.current = null;
    const { draft } = active;
    // A ribbon needs some length to lay its strip along.
    if (brushById(draft.brush).kind === "ribbon" && draft.points.length < 2) {
      requestDraw();
      return false;
    }
    dispatch({ type: "add", item: { ...draft, id: nextId() } });
    requestDraw();
    return true;
  };

  /**
   * Where a point holds the selection's frame, if anywhere: on a corner or
   * an edge, a drag resizes those sides; just outside a corner, it turns
   * the selection. A grip reaches a quarter of the frame in at most, so
   * even a thin shape keeps a middle to move it by.
   */
  const gripAt = (x: number, y: number): Grip | null => {
    if (!frame) return null;
    const [lx, ly] = toFrame(frame, x, y);
    const half = [frame.w / 2, frame.h / 2];
    const reach = px(HANDLE_REACH_PX);
    // How far outside each pair of edges the point is (negative inside),
    // and whether that is within a grip's reach.
    const out = [Math.abs(lx) - half[0], Math.abs(ly) - half[1]];
    const near = out.map((d, axis) => d <= reach && d >= -Math.min(reach, half[axis] / 2));
    const side = (value: number): Side => (value < 0 ? -1 : 1);
    const [sx, sy] = [side(lx), side(ly)];
    if (near[0] && near[1]) return { kind: "resize", x: sx, y: sy };
    if (near[1] && out[0] <= 0) return { kind: "resize", x: 0, y: sy };
    if (near[0] && out[1] <= 0) return { kind: "resize", x: sx, y: 0 };
    const turnReach = px(ROTATE_REACH_PX);
    const outside = out[0] > 0 || out[1] > 0;
    const byCorner = out.every((d) => d <= turnReach && d > -turnReach);
    if (outside && byCorner) return { kind: "rotate", x: sx, y: sy };
    return null;
  };

  /** Picks exactly these items (none clears the selection), saying so. */
  const selectOnly = (targets: Item[]) => {
    setSelectedIds(targets.map((target) => target.id));
    setAnnouncement(describeSelection(targets));
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (gesture.current || event.button !== 0) return;
    // A Cmd let go where the page didn't hear it (another window had the
    // keys) ends the loan here.
    const stale = lent && !commandHeld(event);
    if (stale) returnTool();
    const current = stale && !selectedIds.length ? tool : activeTool;
    const point = toPoster(event);
    const capture = () => frameRef.current!.setPointerCapture(event.pointerId);

    if (current === "draw") {
      const p = pressureOf(event.nativeEvent, null);
      if (beginStroke(event.pointerId, { ...point, p }, event.timeStamp)) capture();
      return;
    }

    if (current === "shape") {
      const style = newInk();
      if (!style) return;
      gesture.current = {
        kind: "shape",
        source: event.pointerId,
        from: [point.x, point.y],
        draft: { type: "shape", shape: shapeKind, x: point.x, y: point.y, w: 0, h: 0, angle: 0, ...style },
      };
      capture();
      return;
    }

    // Select: a corner or an edge of the selection's frame resizes it,
    // just outside a corner turns it; an item moves.
    const grip = gripAt(point.x, point.y);
    if (grip && frame) {
      dispatch({ type: "settle" });
      setOverGrip(grip);
      const held = { source: event.pointerId, frame, items: selection };
      if (grip.kind === "rotate") {
        gesture.current = {
          kind: "rotate",
          ...held,
          from: Math.atan2(point.y - frame.y, point.x - frame.x),
        };
        setReadout(turnLabel(0));
      } else {
        gesture.current = { kind: "resize", ...held, grip };
      }
      capture();
      return;
    }
    const hit = itemAt(poster.items, point.x, point.y, px(PICK_SLACK_PX));
    // Cmd adds to the selection in Select, but not while it is what lends
    // Select: then only Shift adds.
    const adding = event.shiftKey || (!lent && commandHeld(event));
    // Inside a group's frame, even between its items, a drag moves it all.
    if (!hit && !adding && frame && selection.length > 1) {
      const [lx, ly] = toFrame(frame, point.x, point.y);
      if (Math.abs(lx) <= frame.w / 2 && Math.abs(ly) <= frame.h / 2) {
        beginMove(event.pointerId, point, selection, primary!, false);
        capture();
        return;
      }
    }
    if (!hit) {
      // On bare poster, a box picks what it touches; with Shift, adding.
      if (!adding) selectOnly([]);
      gesture.current = {
        kind: "marquee",
        source: event.pointerId,
        from: [point.x, point.y],
        base: adding ? activeIds : [],
      };
      capture();
      return;
    }
    // With Shift (or Cmd/Ctrl) a press adds the item or takes it out; a
    // plain press on a picked item keeps the rest, so they move together.
    const others = activeIds.filter((id) => id !== hit.id);
    const ids =
      adding && activeIds.includes(hit.id)
        ? others
        : adding || activeIds.includes(hit.id)
          ? [...others, hit.id]
          : [hit.id];
    const items = poster.items.filter((entry) => ids.includes(entry.id));
    setSelectedIds(ids);
    setAnnouncement(describeSelection(items));
    if (!ids.includes(hit.id)) return;
    beginMove(event.pointerId, point, items, hit, !adding);
    capture();
  };

  /** Starts moving items, held at `point`. */
  const beginMove = (
    source: number,
    point: { x: number; y: number },
    items: Item[],
    pressed: Item,
    alone: boolean,
  ) => {
    dispatch({ type: "settle" });
    const box = unionBounds(items.map(itemBounds));
    gesture.current = {
      kind: "move",
      source,
      from: [point.x, point.y],
      items,
      centre: [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
      pressed,
      alone,
      moved: false,
    };
  };

  /**
   * The angle tag while turning: a lone shape's angle on the page; a
   * group's turn so far, signed.
   */
  const turnLabel = (by: number, shapeAngle?: number) => {
    if (shapeAngle !== undefined) return `${degreesOf(shapeAngle)}°`;
    const degrees = Math.round(wrapAngle(by) / DEGREE);
    return `${degrees > 0 ? "+" : degrees < 0 ? "−" : ""}${Math.abs(degrees)}°`;
  };

  /** Shows the guides, buzzing as the middle settles onto a line. */
  const showGuides = (x: boolean, y: boolean) => {
    const before = snapped.current;
    const lands = (x && !before.x) || (y && !before.y);
    if (lands && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      playHaptic("selection");
    }
    snapped.current = { x, y };
    setGuides((current) =>
      current?.x === x && current.y === y ? current : { x, y },
    );
  };

  /** The marks that follow the pointer: the brush, the turn arrow, the angle. */
  const moveCursor = (event: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const position = `${event.clientX - rect.left}px ${event.clientY - rect.top}px`;
    for (const mark of [cursorRef.current, turnCursorRef.current, angleRef.current]) {
      if (mark) mark.style.translate = position;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    moveCursor(event);
    const active = gesture.current;
    if (!active || active.source !== event.pointerId) {
      // Hovering in Select: which item, or grip, is under the pointer.
      if (activeTool !== "select" || event.pointerType === "touch") return;
      const { x, y } = toPoster(event);
      const grip = gripAt(x, y);
      const hit = grip ? undefined : itemAt(poster.items, x, y, px(PICK_SLACK_PX));
      if (grip?.kind !== overGrip?.kind || grip?.x !== overGrip?.x || grip?.y !== overGrip?.y) {
        setOverGrip(grip);
      }
      if ((hit?.id ?? null) !== hoveredId) setHoveredId(hit?.id ?? null);
      return;
    }

    if (active.kind === "draw") {
      // Every sample the browser took since the last event, not just the
      // latest: curves stay curved at speed.
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const sample of samples.length ? samples : [event.nativeEvent]) {
        const raw = toPoster(sample);
        const p = pressureOf(sample, active.pen);
        active.pen.x += (raw.x - active.pen.x) * STREAMLINE;
        active.pen.y += (raw.y - active.pen.y) * STREAMLINE;
        active.pen.p = p;
        active.pen.t = sample.timeStamp;
        const last = active.draft.points[active.draft.points.length - 1];
        if (Math.hypot(active.pen.x - last.x, active.pen.y - last.y) >= MIN_POINT_GAP) {
          active.draft.points.push({ x: active.pen.x, y: active.pen.y, p });
        }
      }
      requestDraw();
      return;
    }

    const point = toPoster(event);
    if (active.kind === "shape") {
      // The box from the press to the pointer; with Shift, a square one.
      const [fromX, fromY] = active.from;
      let w = point.x - fromX;
      let h = point.y - fromY;
      if (event.shiftKey) {
        const side = Math.max(Math.abs(w), Math.abs(h));
        w = Math.sign(w || 1) * side;
        h = Math.sign(h || 1) * side;
      }
      active.draft = {
        ...active.draft,
        x: fromX + w / 2,
        y: fromY + h / 2,
        w: Math.abs(w),
        h: Math.abs(h),
      };
      requestDraw();
      return;
    }

    if (active.kind === "marquee") {
      const [fromX, fromY] = active.from;
      const box: Bounds = {
        minX: Math.min(fromX, point.x),
        minY: Math.min(fromY, point.y),
        maxX: Math.max(fromX, point.x),
        maxY: Math.max(fromY, point.y),
      };
      setMarquee(box);
      const touched = poster.items
        .filter((entry) => overlaps(itemBounds(entry), box))
        .map((entry) => entry.id);
      const ids = [...active.base, ...touched.filter((id) => !active.base.includes(id))];
      setSelectedIds((current) =>
        current.length === ids.length && current.every((id, i) => id === ids[i])
          ? current
          : ids,
      );
      return;
    }

    if (active.kind === "move") {
      let dx = point.x - active.from[0];
      let dy = point.y - active.from[1];
      // A press that barely moves is a click, not a drag.
      if (!active.moved && Math.hypot(dx, dy) < px(CLICK_DRAG_PX)) return;
      active.moved = true;
      // The guides: the middle of what moves snaps to the poster's centre
      // lines, unless Alt is held.
      const reach = event.altKey ? -1 : px(SNAP_PX);
      const [cx, cy] = active.centre;
      const onX = Math.abs(cx + dx - 0.5) <= reach;
      const onY = Math.abs(cy + dy) <= reach;
      if (onX) dx = 0.5 - cx;
      if (onY) dy = -cy;
      showGuides(onX, onY);
      dispatch({
        type: "edit",
        changes: active.items.map((item) => ({
          id: item.id,
          change:
            item.type === "shape"
              ? { x: item.x + dx, y: item.y + dy }
              : { dx: item.dx + dx, dy: item.dy + dy },
        })),
      });
      return;
    }

    // A lone shape is its own frame; anything else turns and scales as a
    // group inside the frame it had at the press.
    const lone = active.items.length === 1 && active.items[0].type === "shape"
      ? active.items[0]
      : null;

    if (active.kind === "rotate") {
      // Everything turns about the frame's centre as far as the pointer has
      // gone round it. With Shift, a lone shape snaps to whole steps on the
      // page, a group to whole steps of its turn.
      const { frame: start, items, from } = active;
      const swept = Math.atan2(point.y - start.y, point.x - start.x) - from;
      const step = TURN_STEP * DEGREE;
      const by = !event.shiftKey
        ? swept
        : lone
          ? Math.round((lone.angle + swept) / step) * step - lone.angle
          : Math.round(swept / step) * step;
      dispatch({ type: "edit", changes: turnAbout(items, [start.x, start.y], by) });
      if (!lone) setLiveFrame({ ...start, angle: start.angle + by });
      setReadout(lone ? turnLabel(by, wrapAngle(lone.angle + by)) : turnLabel(by));
      return;
    }

    // Resize: each held side follows the pointer while the side opposite
    // stays put; a side not held keeps its place. Measured in the frame's
    // own (turned) space. With Shift, a corner keeps the proportions.
    const { frame: start, grip, items } = active;
    const local = toFrame(start, point.x, point.y);
    const size = [start.w, start.h];
    const centre = [0, 0];
    const held = [grip.x, grip.y];
    const span = (axis: number) => {
      const anchor = (-held[axis] * size[axis]) / 2;
      return Math.max(MIN_SHAPE_SIZE, Math.abs(local[axis] - anchor));
    };
    if (event.shiftKey && grip.x && grip.y) {
      const scale = Math.max(span(0) / start.w, span(1) / start.h);
      size[0] = start.w * scale;
      size[1] = start.h * scale;
    } else {
      for (const axis of [0, 1]) if (held[axis]) size[axis] = span(axis);
    }
    for (const axis of [0, 1]) {
      if (!held[axis]) continue;
      const anchor = (-held[axis] * (axis ? start.h : start.w)) / 2;
      const away = Math.sign(local[axis] - anchor) || held[axis];
      centre[axis] = anchor + (away * size[axis]) / 2;
    }
    const [x, y] = fromFrame(start, centre[0], centre[1]);
    const to: Frame = { x, y, w: size[0], h: size[1], angle: start.angle };
    dispatch({ type: "edit", changes: refit(items, start, to) });
    if (!lone) setLiveFrame(to);
  };

  const endGesture = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (!active || active.source !== event.pointerId) return;

    if (active.kind === "draw") {
      // The line ends where the pointer let go, not where smoothing had it.
      if (event.type === "pointerup") {
        const end = toPoster(event);
        const last = active.draft.points[active.draft.points.length - 1];
        if (Math.hypot(end.x - last.x, end.y - last.y) >= MIN_POINT_GAP) {
          active.draft.points.push({ ...end, p: active.pen.p });
        }
      }
      finishStroke();
      return;
    }

    gesture.current = null;
    if (active.kind === "shape") {
      if (event.type !== "pointerup") {
        requestDraw();
        return;
      }
      // A click, not a drag: the shape lands at its default size there.
      const clicked = Math.max(active.draft.w, active.draft.h) < px(CLICK_DRAG_PX);
      const shape: ShapeItem = {
        ...active.draft,
        ...(clicked && {
          x: active.from[0],
          y: active.from[1],
          w: DEFAULT_SHAPE_SIZE,
          h: DEFAULT_SHAPE_SIZE,
        }),
        id: nextId(),
      };
      dispatch({ type: "add", item: shape });
      // Like a design tool: the new shape comes selected, ready to adjust.
      setTool("select");
      setSelectedIds([shape.id]);
      setAnnouncement(`${shapeLabel(shape.shape)} added and selected`);
      requestDraw();
      return;
    }
    if (active.kind === "marquee") {
      setMarquee(null);
      setAnnouncement(describeSelection(selection));
      return;
    }
    if (active.kind === "move") {
      setGuides(null);
      snapped.current = { x: false, y: false };
      // A plain click on one of several picked items, with no drag, picks
      // just that one.
      if (!active.moved && active.alone && active.items.length > 1) {
        selectOnly([active.pressed]);
      }
    }
    if (active.kind === "rotate" || active.kind === "resize") {
      setLiveFrame(null);
      setReadout(null);
      if (active.kind === "rotate" && readout) {
        setAnnouncement(
          active.items.length === 1 && active.items[0].type === "shape"
            ? `Turned to ${readout}`
            : `Turned ${active.items.length === 1 ? "it" : `${active.items.length} items`} ${readout}`,
        );
      }
    }
    dispatch({ type: "settle" });
  };

  // --- Keyboard. ------------------------------------------------------------

  const describe = (target: Item) =>
    `${poster.items.indexOf(target) + 1} of ${poster.items.length}: ${nameOf(target)}`;

  const describeSelection = (targets: Item[]) =>
    targets.length === 0
      ? "Nothing selected"
      : targets.length === 1
        ? describe(targets[0])
        : `${targets.length} items selected`;

  /** Inside the poster's height, which a format change can shrink. */
  const clampY = (y: number) => Math.min(ratio / 2, Math.max(-ratio / 2, y));

  const describePen = (x: number, y: number) =>
    `${Math.round(x * 100)}% across, ${Math.round((y / ratio + 0.5) * 100)}% down`;

  const nudge = (targets: Item[], x: number, y: number) =>
    dispatch({
      type: "edit",
      changes: targets.map((target) => ({
        id: target.id,
        change:
          target.type === "shape"
            ? { x: target.x + x, y: target.y + y }
            : { dx: target.dx + x, dy: target.dy + y },
      })),
    });

  const onFrameKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Cmd/Ctrl+A picks every item, as in any editor.
    if (
      activeTool === "select" &&
      commandHeld(event) &&
      event.key.toLowerCase() === "a"
    ) {
      event.preventDefault();
      selectOnly(poster.items);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { key } = event;
    const arrow = ARROWS[key];
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;

    if (activeTool === "select") {
      const count = poster.items.length;
      if ((key === "[" || key === "]") && count) {
        event.preventDefault();
        const forward = key === "]";
        const from = primary ? poster.items.indexOf(primary) : -1;
        const index = primary
          ? (from + (forward ? 1 : -1) + count) % count
          : forward
            ? 0
            : count - 1;
        selectOnly([poster.items[index]]);
      } else if (arrow && selection.length) {
        event.preventDefault();
        nudge(selection, arrow[0] * step, arrow[1] * step);
      } else if ((key === "Delete" || key === "Backspace") && selection.length) {
        event.preventDefault();
        deleteSelected();
      } else if (key === "Escape" && selection.length) {
        selectOnly([]);
      }
      return;
    }

    if (activeTool !== "draw") return;
    if (arrow) {
      event.preventDefault();
      const x = Math.min(1, Math.max(0, keyPen.x + arrow[0] * step));
      const y = clampY(keyPen.y + arrow[1] * step);
      setKeyPen({ ...keyPen, x, y });
      const active = gesture.current;
      if (active?.kind === "draw" && active.source === "keyboard") {
        active.draft.points.push({ x, y, p: 1 });
        requestDraw();
      }
      setAnnouncement(describePen(x, y));
    } else if (key === " " || key === "Enter") {
      event.preventDefault();
      const active = gesture.current;
      if (active?.kind === "draw" && active.source === "keyboard") {
        const kept = finishStroke();
        setKeyPen({ ...keyPen, down: false });
        setAnnouncement(kept ? "Pen up, stroke added" : "Pen up");
      } else if (
        !active &&
        beginStroke("keyboard", { x: keyPen.x, y: clampY(keyPen.y), p: 1 }, event.timeStamp)
      ) {
        setKeyPen({ ...keyPen, y: clampY(keyPen.y), down: true });
        setAnnouncement(`Pen down, ${describePen(keyPen.x, clampY(keyPen.y))}`);
      }
    } else if (key === "Escape" && gesture.current?.kind === "draw") {
      finishStroke();
      setKeyPen({ ...keyPen, down: false });
      setAnnouncement("Pen up");
    }
  };

  const onFrameBlur = () => {
    const active = gesture.current;
    if (active?.kind !== "draw" || active.source !== "keyboard") return;
    finishStroke();
    setKeyPen((current) => ({ ...current, down: false }));
  };

  // --- Panel. ---------------------------------------------------------------

  const changeTool = (next: Tool) => {
    setTool(next);
    setLent(false);
    setHoveredId(null);
    setOverGrip(null);
    if (next !== "select") setSelectedIds([]);
  };

  /**
   * Cmd let go: the tool picked comes back, unless something got selected
   * (or is moving) on the loan, which keeps Select, as a new shape does.
   */
  const returnTool = () => {
    setLent(false);
    if (selectedIds.length || gesture.current) {
      setTool("select");
    } else {
      setHoveredId(null);
      setOverGrip(null);
    }
  };

  // Holding Cmd (Ctrl) anywhere lends Select; letting go, or leaving the
  // window while it's held (Cmd+Tab), gives it back. Not in a text box,
  // where Cmd is for its own editing keys, nor mid-stroke.
  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (!isCommandKey(event.key) || event.repeat || lent) return;
      if (tool === "select" || gesture.current || isTextBox(event.target)) return;
      setLent(true);
    };
    const onUp = (event: KeyboardEvent) => {
      if (isCommandKey(event.key) && lent) returnTool();
    };
    const onBlur = () => {
      if (lent) returnTool();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  });

  /** Keeps the selection to paste later, as it is now. */
  const copySelection = () => {
    clipboard.current = selection;
    setAnnouncement(
      selected ? `${nameOf(selected)} copied` : `${selection.length} items copied`,
    );
  };

  /**
   * Lays copies of what was copied on top, a step down and right, and
   * selects them; the next paste lands a step further on.
   */
  const paste = () => {
    const copies = clipboard.current.map((entry): Item => {
      const id = nextId();
      return entry.type === "shape"
        ? { ...entry, id, x: entry.x + PASTE_OFFSET, y: entry.y + PASTE_OFFSET }
        : { ...entry, id, dx: entry.dx + PASTE_OFFSET, dy: entry.dy + PASTE_OFFSET };
    });
    if (!copies.length) return;
    clipboard.current = copies;
    dispatch({ type: "insert", items: copies });
    setTool("select");
    setSelectedIds(copies.map((entry) => entry.id));
    setAnnouncement(
      copies.length === 1
        ? `${nameOf(copies[0])} pasted and selected`
        : `${copies.length} items pasted and selected`,
    );
  };

  /**
   * The same change to every picked item; each takes the parts that are
   * its own (a brush only reaches strokes, a shape only shapes).
   */
  const editSelection = (change: ItemChange) =>
    dispatch({
      type: "edit",
      changes: selection.map((item) => ({ id: item.id, change })),
    });

  /** Changes the selection, or the settings for the next item. */
  const changeInk = (change: Partial<InkStyle>) => {
    if (selection.length) editSelection(change);
    else setInk((current) => ({ ...current, ...change }));
  };
  const changePen = (change: Partial<PenStyle>) => {
    if (selection.length) editSelection(change);
    else setPen((current) => ({ ...current, ...change }));
  };
  const changeShape = (shape: ShapeKind) => {
    if (selection.length) editSelection({ shape });
    else setShapeKind(shape);
  };

  // A visit to a color picker is one step to undo, apart from the edits
  // before and after it.
  const settle = () => dispatch({ type: "settle" });

  /** Turns the selection about its frame's centre, as one step. */
  const turn = (degrees: number) => {
    if (!frame) return;
    const by = degrees * DEGREE;
    dispatch({ type: "settle" });
    dispatch({ type: "edit", changes: turnAbout(selection, [frame.x, frame.y], by) });
    dispatch({ type: "settle" });
    setAnnouncement(
      selected?.type === "shape"
        ? `Turned to ${degreesOf(selected.angle + by)}°`
        : `Turned ${turnLabel(by)}`,
    );
  };

  // A button whose action leaves it disabled, or gone, hands focus to the
  // poster, so a keyboard user is not dropped onto the page.
  const handOffFocus = (button: HTMLButtonElement) => {
    if (document.activeElement === button) {
      frameRef.current?.focus({ preventScroll: true });
    }
  };

  const deleteSelected = () => {
    if (!selection.length) return;
    dispatch({ type: "delete", ids: selection.map((item) => item.id) });
    setSelectedIds([]);
    setAnnouncement(
      selected ? `${nameOf(selected)} deleted` : `${selection.length} items deleted`,
    );
  };

  /** Whether any picked item has an unpicked neighbour that way to pass. */
  const canReorder = (by: 1 | -1) =>
    selection.some((item) => {
      const next = poster.items[poster.items.indexOf(item) + by];
      return next !== undefined && !activeIds.includes(next.id);
    });

  const reorder = (by: 1 | -1) => {
    if (!selection.length) return;
    dispatch({ type: "reorder", ids: selection.map((item) => item.id), by });
    setAnnouncement(by > 0 ? "Brought forward" : "Sent backward");
  };

  const undo = () => {
    if (!state.history.length) return;
    dispatch({ type: "undo" });
    setAnnouncement("Undone");
  };

  const loadLayout = (paper: string, items: Item[], name: string) => {
    dispatch({ type: "load", paper, items });
    setSelectedIds([]);
    setAnnouncement(name);
  };

  const onDownload = async () => {
    const made = renderer.current;
    if (!made || poster.paper === null) return;
    setExporting(true);
    await nextPaint();
    const blob = await made.toBlob(poster);
    setExporting(false);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = EXPORT_NAME;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
    setAnnouncement(`Downloading ${EXPORT_NAME}`);
  };

  const takeImage = async (file: File | undefined) => {
    if (!file) return;
    try {
      const image = await loadImage(file);
      dispatch({ type: "image", image });
      setImageError(false);
      setAnnouncement(`${file.name} is under the poster`);
    } catch {
      setImageError(true);
    }
  };

  const onDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDropping(true);
  };

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropping(false);
    takeImage(event.dataTransfer.files[0]);
  };

  // Shortcuts anywhere in the studio: Cmd/Ctrl+Z undoes, C copies the
  // selection and V pastes it, except in a text or number box (where they
  // edit the text) or with page text selected; D, S and V pick a tool,
  // except while typing into a field.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key.toLowerCase();
    const textSelected = !(window.getSelection()?.isCollapsed ?? true);
    if (
      commandHeld(event) &&
      !event.shiftKey &&
      !event.altKey &&
      !isTextBox(event.target) &&
      !textSelected
    ) {
      if (key === "z") {
        event.preventDefault();
        undo();
        return;
      }
      if (key === "c" && selection.length) {
        event.preventDefault();
        copySelection();
        return;
      }
      if (key === "v" && clipboard.current.length) {
        event.preventDefault();
        paste();
        return;
      }
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Not while typing into a field, nor in a menu: React passes a menu's
    // keys up through its portal, where a letter is a typeahead search.
    if (
      event.target instanceof HTMLInputElement ||
      !event.currentTarget.contains(event.target as Node)
    ) {
      return;
    }
    const next = TOOL_KEYS[key];
    if (next && !gesture.current) {
      changeTool(next);
      setAnnouncement(`${TOOL_OPTIONS.find((option) => option.value === next)!.label} tool`);
    }
  };

  const cursorSize = frameWidth * strokeWidth(brushById(pen.brush), pen.size);
  const handleSize = px(HANDLE_SIZE_PX);
  const glyphTurn =
    overGrip?.kind === "rotate" && frame
      ? Math.atan2(overGrip.y, overGrip.x) - TOP_LEFT + frame.angle
      : 0;
  const source = sourceUrl(SOURCE_PATH);

  return (
    <div
      className="poster-studio"
      style={{ "--poster-ratio": ratio } as React.CSSProperties}
      onKeyDown={onKeyDown}
    >
      {/* --- Layouts: places to start. --- */}
      <aside
        className="poster-studio-panel poster-studio-library enter"
        style={{ "--i": 1 } as React.CSSProperties}
        aria-labelledby={titleId}
      >
        <header className="poster-studio-heading">
          <BackLink href="/#playground" />
          <h1 id={titleId} className="poster-studio-title">
            {item.name}
          </h1>
          <p className="poster-studio-subtitle">{item.meta}</p>
        </header>

        <section className="poster-studio-section" aria-labelledby={layoutsId}>
          <h2 id={layoutsId} className="poster-studio-legend">
            Layouts
          </h2>
          <Button
            variant="outline"
            icon={Dices}
            disabled={!palette}
            onClick={() => {
              if (!palette) return;
              const { paper, items } = randomLayout(palette, poster, ratio, nextId);
              loadLayout(paper, items, "Random layout");
            }}
          >
            Random layout
          </Button>
          <ul className="poster-studio-layouts">
            {LAYOUTS.map((layout) => (
              <li key={layout.id}>
                <button
                  type="button"
                  className="poster-studio-layout"
                  disabled={!palette}
                  data-sound="tick"
                  onClick={() => {
                    if (!palette) return;
                    const { paper, items } = layoutItems(layout, palette, ratio, nextId);
                    loadLayout(paper, items, `${layout.name} layout`);
                  }}
                >
                  <span
                    className="poster-studio-layout-preview"
                    style={
                      thumbnails[layout.id]
                        ? { backgroundImage: `url(${thumbnails[layout.id]})` }
                        : undefined
                    }
                  />
                  <span className="poster-studio-layout-name">{layout.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {source && (
          <p className="poster-studio-source">
            <a href={source} target="_blank" rel="noreferrer" data-sound="swoosh">
              View source
            </a>
          </p>
        )}
      </aside>

      {/* --- The poster. --- */}
      <div className="poster-studio-workspace">
        <div className="poster-studio-stage">
          <div
            ref={frameRef}
            className="poster-studio-frame enter"
            role="application"
            aria-label="Poster"
            aria-describedby={hintId}
            tabIndex={0}
            data-tool={activeTool}
            data-over={
              overGrip?.kind === "rotate"
                ? "rotate"
                : overGrip
                  ? "handle"
                  : hoveredId !== null
                    ? "item"
                    : undefined
            }
            data-dropping={dropping || undefined}
            style={
              {
                "--i": 3,
                "--resize-cursor":
                  overGrip?.kind === "resize" && frame
                    ? resizeCursor(overGrip, frame.angle)
                    : undefined,
              } as React.CSSProperties
            }
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endGesture}
            onPointerCancel={endGesture}
            onLostPointerCapture={endGesture}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={onFrameKeyDown}
            onBlur={onFrameBlur}
            onDragOver={onDragOver}
            onDragLeave={() => setDropping(false)}
            onDrop={onDrop}
          >
            <canvas ref={canvasRef} className="poster-studio-canvas" aria-hidden="true" />
            <svg
              className="poster-studio-marks"
              viewBox={`0 ${-ratio / 2} 1 ${ratio}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              focusable="false"
            >
              {hovered && (
                <path className="poster-studio-outline" data-hovered="" d={outlineOf(hovered)} />
              )}
              {selection.map((item) => (
                <path key={item.id} className="poster-studio-outline" d={outlineOf(item)} />
              ))}
              {marquee && (
                <rect
                  className="poster-studio-marquee"
                  x={marquee.minX}
                  y={marquee.minY}
                  width={marquee.maxX - marquee.minX}
                  height={marquee.maxY - marquee.minY}
                />
              )}
              {frame && !ownFrame && (
                <path
                  className="poster-studio-outline poster-studio-frame-box"
                  d={`${(
                    [
                      [-1, -1],
                      [1, -1],
                      [1, 1],
                      [-1, 1],
                    ] as const
                  )
                    .map(([gx, gy], index) => {
                      const [x, y] = fromFrame(frame, (gx * frame.w) / 2, (gy * frame.h) / 2);
                      return `${index ? "L" : "M"}${x} ${y}`;
                    })
                    .join("")}Z`}
                />
              )}
              {frame &&
                GRIPS.map(([gx, gy]) => {
                  const [x, y] = fromFrame(frame, (gx * frame.w) / 2, (gy * frame.h) / 2);
                  return (
                    <rect
                      key={`${gx}${gy}`}
                      className="poster-studio-handle"
                      x={x - handleSize / 2}
                      y={y - handleSize / 2}
                      width={handleSize}
                      height={handleSize}
                    />
                  );
                })}
            </svg>
            {guides && (
              <svg
                className="poster-studio-guides"
                viewBox={`0 ${-ratio / 2} 1 ${ratio}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                focusable="false"
              >
                <line
                  className="poster-studio-guide"
                  data-aligned={guides.x || undefined}
                  x1={0.5}
                  y1={-ratio / 2}
                  x2={0.5}
                  y2={ratio / 2}
                />
                <line
                  className="poster-studio-guide"
                  data-aligned={guides.y || undefined}
                  x1={0}
                  y1={0}
                  x2={1}
                  y2={0}
                />
              </svg>
            )}
            <span
              ref={cursorRef}
              className="poster-studio-cursor"
              aria-hidden="true"
              style={{ "--cursor-size": `${cursorSize}px` } as React.CSSProperties}
            />
            {/* Just outside a corner, an arrow curving round it stands in for
                the pointer; while the shape turns, its angle shows beside. */}
            <span
              ref={turnCursorRef}
              className="poster-studio-turn-cursor"
              aria-hidden="true"
              style={{ "--glyph-turn": `${glyphTurn}rad` } as React.CSSProperties}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                focusable="false"
              >
                <path d="M6 18A12 12 0 0 1 18 6" />
                <path d="m3 15 3 3 3-3" />
                <path d="m15 3 3 3-3 3" />
              </svg>
            </span>
            <span
              ref={angleRef}
              className="poster-studio-angle"
              aria-hidden="true"
              hidden={readout === null}
            >
              {readout}
            </span>
            <span
              className="poster-studio-key-pen"
              aria-hidden="true"
              data-down={keyPen.down || undefined}
              style={
                {
                  "--cursor-size": `${cursorSize}px`,
                  left: `${keyPen.x * 100}%`,
                  top: `${(clampY(keyPen.y) / ratio + 0.5) * 100}%`,
                } as React.CSSProperties
              }
            />
            {!supported && (
              <p className="poster-studio-unsupported">
                This poster draws with WebGL 2, which this browser doesn’t offer.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* --- The inspector: the selection, or what comes next. --- */}
      <aside
        className="poster-studio-panel poster-studio-inspector enter"
        style={{ "--i": 4 } as React.CSSProperties}
        aria-label="Poster settings"
      >
        <div className="poster-studio-settings">
          <IconButton
            variant="ghost"
            icon={Undo2}
            aria-label="Undo"
            className="poster-studio-undo"
            disabled={!state.history.length}
            onClick={(event) => {
              if (state.history.length === 1) handOffFocus(event.currentTarget);
              undo();
            }}
          />
          <SoundToggle />
          <ThemeToggle />
        </div>

        {/* While Cmd is held the switcher shows Select, the tool on loan. */}
        <Section title="Tool">
          <VariantSwitcher
            label="Tool"
            options={TOOL_OPTIONS}
            value={activeTool}
            onChange={changeTool}
          />
        </Section>

        {selection.length > 0 && (
          <section className="poster-studio-section poster-studio-selection" aria-label="Selection">
            <p className="poster-studio-selection-text">
              {selected
                ? `${nameOf(selected)}, ${selectedIndex + 1} of ${poster.items.length}`
                : `${selection.length} items selected`}
            </p>
            <div className="poster-studio-row">
              <IconButton
                variant="ghost"
                icon={ArrowUp}
                aria-label="Bring forward"
                disabled={!canReorder(1)}
                onClick={() => reorder(1)}
              />
              <IconButton
                variant="ghost"
                icon={ArrowDown}
                aria-label="Send backward"
                disabled={!canReorder(-1)}
                onClick={() => reorder(-1)}
              />
              {frame && (
                <>
                  <IconButton
                    variant="ghost"
                    icon={RotateCcw}
                    aria-label={`Turn left ${TURN_STEP}°`}
                    onClick={() => turn(-TURN_STEP)}
                  />
                  <IconButton
                    variant="ghost"
                    icon={RotateCw}
                    aria-label={`Turn right ${TURN_STEP}°`}
                    onClick={() => turn(TURN_STEP)}
                  />
                </>
              )}
              <IconButton
                variant="ghost"
                icon={Trash2}
                aria-label={
                  selected
                    ? `Delete ${nameOf(selected).toLowerCase()}`
                    : `Delete ${selection.length} items`
                }
                onClick={(event) => {
                  handOffFocus(event.currentTarget);
                  deleteSelected();
                }}
              />
            </div>
          </section>
        )}

        {showPen && (
          <Section title="Pen">
            <BrushPicker
              value={shownPen.brush}
              onChange={(brush) => changePen({ brush })}
              previews={previews}
            />
            <div className="poster-studio-field">
              <span className="poster-studio-caption" aria-hidden="true">
                Size
              </span>
              <Slider
                label="Size"
                value={shownPen.size}
                onChange={(size) => changePen({ size: Math.round(size) })}
                celebrate={false}
                readout="end"
              />
            </div>
          </Section>
        )}

        {showShape && (
          <Section title="Shape">
            <VariantSwitcher
              label="Shape"
              options={SHAPE_OPTIONS}
              value={shownShape}
              onChange={changeShape}
            />
          </Section>
        )}

        {showInk && (
          <Section title="Ink">
            <BlendPicker
              value={shownInk.mode}
              onChange={(mode) => changeInk({ mode })}
              onPreview={selection.length ? setPreview : undefined}
            />
            <ColorField
              label="Color"
              value={shownInk.color}
              onChange={(color) => changeInk({ color })}
              opacity={shownInk.opacity}
              onOpacityChange={(opacity) => changeInk({ opacity })}
              swatchesLabel="Paints"
              swatches={PAINTS}
              token={paintToken}
              colors={palette?.paints ?? null}
              onOpenChange={settle}
            />
          </Section>
        )}

        <Section title="Poster">
          <div className="poster-studio-field">
            <span className="poster-studio-caption" aria-hidden="true">
              Format
            </span>
            <VariantSwitcher
              label="Format"
              options={[...FORMATS]}
              value={poster.format}
              onChange={(format) => dispatch({ type: "format", format })}
            />
          </div>
          <ColorField
            label="Paper"
            value={poster.paper}
            onChange={(paper) => dispatch({ type: "paper", paper })}
            swatchesLabel="Papers"
            swatches={PAPERS}
            token={paperToken}
            colors={palette?.papers ?? null}
            onOpenChange={settle}
          />
          <div className="poster-studio-row poster-studio-image-row">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                takeImage(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <Button variant="outline" icon={ImagePlus} onClick={() => fileRef.current?.click()}>
              {poster.image ? "Replace image" : "Add image"}
            </Button>
            {poster.image && (
              <Button
                variant="ghost"
                icon={X}
                onClick={(event) => {
                  handOffFocus(event.currentTarget);
                  dispatch({ type: "image", image: null });
                  setAnnouncement("Image removed");
                }}
              >
                Remove image
              </Button>
            )}
            {imageError && (
              <p className="poster-studio-error" role="alert">
                That file isn’t an image this browser can open.
              </p>
            )}
          </div>
        </Section>

        <div className="poster-studio-actions">
          <Button
            variant="ghost"
            icon={Shuffle}
            disabled={empty || !palette}
            onClick={() => {
              if (!palette) return;
              const { paper, items } = remix(poster, palette);
              loadLayout(paper, items, "Remixed the colors and blend modes");
            }}
          >
            Remix
          </Button>
          <Button
            variant="ghost"
            icon={Trash2}
            disabled={empty}
            data-sound="swoosh"
            onClick={(event) => {
              handOffFocus(event.currentTarget);
              dispatch({ type: "clear" });
              setSelectedIds([]);
              setAnnouncement("Poster cleared");
            }}
          >
            Clear
          </Button>
          <Button
            variant="solid"
            icon={Download}
            className="poster-studio-download"
            disabled={(empty && !poster.image) || !supported}
            isLoading={exporting}
            data-sound="send"
            onClick={onDownload}
          >
            Download PNG
          </Button>
        </div>
      </aside>

      <p id={hintId} className="sr-only">
        D, S and V pick the Draw, Shape and Select tools, and holding
        Command or Control selects until it is let go. Draw with a mouse,
        a finger or a pen: a pen’s pressure sets the line’s weight, and
        otherwise your speed does. With the keyboard, the arrow keys move
        the pen, Shift moves it further, and Space or Enter puts it down and
        lifts it. With Shape, drag to draw a shape or click to drop one. With
        Select, click a stroke or a shape to edit it, drag it to move it,
        drag a corner of a shape to resize it, an edge to move just that
        side, or just outside a corner to turn it, with Shift to snap the
        turn to 15 degrees. Shift-click adds to the selection, dragging on
        bare poster selects what the box touches, and Command or Control A
        selects everything; what moves snaps to the poster’s centre lines,
        unless Alt is held. Command or Control C copies the selection and V
        pastes it, a step down and right. The square brackets step
        through them, the arrow keys nudge the selection, Delete removes it
        and Escape lets it go. Command or Control Z undoes. Drop an image on
        the poster to draw over it.
      </p>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

export default PosterStudio;
