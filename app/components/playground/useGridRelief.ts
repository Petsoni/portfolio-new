"use client";

// ---------------------------------------------------------------------------
// Grid Paint's Relief view: the scene from grid-relief.ts drawn on a canvas
// over the flat frame, with its motion. The board tips back, turns and
// raises its blocks on springs; a block painted in relief rises to its
// height, a cleared picture sinks back into the board.
//
// Motion here is drawn frame by frame rather than by CSS transforms: a 3D
// view of the picture shows faces the flat one doesn't have and reorders
// them as it turns, which no transform of the flat picture can do. It is
// still interruptible (springs, retargeted mid-flight) and goes still with
// motion reduced.
// ---------------------------------------------------------------------------

import { useEffect, useMemo, useRef, useState } from "react";
import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from "motion/react";
import { FRAME, type Painting, type Point, type Tiling } from "./grid-geometry";
import {
  colorHeights,
  drawScene,
  partsOf,
  pickCell,
  projectionOf,
  sceneOf,
  type Part,
  type Scene,
} from "./grid-relief";

// The board starts turned this far, so its blocks show two sides, and the
// Turn button turns it on by a step.
const TURN_START = -Math.PI / 6;
const TURN_STEP = Math.PI / 4;
// The board keeps the turn it was given at any relief, until it nears
// flat: below this relief it turns back to the frame's own square, the
// shortest way, so at 0 it meets the flat frame.
const SQUARE_UP_BELOW = 0.12;
const FULL_TURN = 2 * Math.PI;
/** An angle as the same turn within half a turn of none. */
const withinTurn = (angle: number) => angle - FULL_TURN * Math.round(angle / FULL_TURN);
// Below this, in radians, the board faces the way it started.
const FACING_START = 1e-6;
/** Whether a turn faces any other way than the board's first. */
const turnedFromStart = (angle: number) =>
  Math.abs(withinTurn(angle - TURN_START)) > FACING_START;
// While the relief rises, it sweeps from the back of the board to the
// front: the frontmost blocks trail by this share of what is left to rise.
// Settled, at any relief, every block stands at the same share.
const STAGGER = 0.35;
// Below this relief the flat frame shows instead of the canvas.
const SHOWN_FROM = 0.001;
// The --ease-melt spring (damping ratio 0.65, settled to 1% by its end),
// for heights drawn per frame. Keep in step with the token in global.scss.
const DAMPING = 0.65;
const SETTLED = 4.6;
// The SCSS $preview-opacity: a hovered cell shows the paint at this.
const PREVIEW_OPACITY = 0.4;
// A stroke across the relief is picked this often along it, in frame units.
const PICK_GAP = 6;
// The board's tip and turn spring over --duration-melt with this much
// bounce: a hint of the wobble the melt's own spring has.
const VIEW_BOUNCE = 0.2;

/** The --ease-melt spring at progress t (0 to 1); it overshoots past 1. */
function meltSpring(t: number) {
  if (t >= 1) return 1;
  const omega = SETTLED / DAMPING;
  const damped = omega * Math.sqrt(1 - DAMPING * DAMPING);
  return (
    1 -
    Math.exp(-DAMPING * omega * t) *
      (Math.cos(damped * t) + ((DAMPING * omega) / damped) * Math.sin(damped * t))
  );
}

/** A duration token in milliseconds. */
function readMs(element: Element, token: string) {
  const value = getComputedStyle(element).getPropertyValue(token).trim();
  return value.endsWith("ms") ? Number.parseFloat(value) : Number.parseFloat(value) * 1000;
}

interface Theme {
  grid: string;
  surface: string;
  focus: string;
  /** In CSS pixels. */
  focusWidth: number;
  /** Milliseconds. */
  melt: number;
  evaporate: number;
  sweep: number;
}

function readTheme(element: Element): Theme {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    grid: token("--line-border"),
    surface: token("--surface-raised"),
    focus: token("--focus-ring-color"),
    focusWidth: Number.parseFloat(token("--focus-ring-width")),
    melt: readMs(element, "--duration-melt"),
    evaporate: readMs(element, "--duration-evaporate"),
    sweep: readMs(element, "--duration-clear-sweep"),
  };
}

interface ReliefInput {
  frame: React.RefObject<HTMLDivElement | null>;
  tiling: Tiling;
  painting: Painting;
  melt: number;
  /** Colours lowest first: the swatches', then custom ones. */
  order: string[];
  hover: string | null;
  /** What the brush lays down, or null for the eraser. */
  paint: string | null;
  cursor: string;
  showCursor: boolean;
}

export function useGridRelief(input: ReliefInput) {
  const reducedMotion = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [relief, setReliefTarget] = useState(0);
  const [shown, setShown] = useState(false);
  const reliefNow = useMotionValue(0);
  const turnNow = useMotionValue(TURN_START);
  const turnTarget = useRef(TURN_START);
  const reliefTarget = useRef(0);
  // Whether the board has been turned from its first angle, for the button
  // that turns it back.
  const [turned, setTurned] = useState(false);
  const latest = useRef(input);
  latest.current = input;
  const theme = useRef<Theme | null>(null);
  const scene = useRef<Scene | null>(null);
  const frameRequest = useRef(0);

  const heights = useMemo(
    () => colorHeights(input.painting, input.order),
    [input.painting, input.order],
  );
  const tallest = Math.max(0, ...heights.values());
  // The picture's melted parts, for the scene to raise.
  const parts = useMemo(
    () => partsOf(input.tiling, input.painting, input.melt),
    [input.tiling, input.painting, input.melt],
  );
  const partsRef = useRef(parts);
  partsRef.current = parts;

  // Each painted cell's height, and the ones rising (or settling) to it.
  const targets = useRef(new Map<string, number>());
  // A rise from nothing is a cell landing: its top grows with it.
  const rises = useRef(
    new Map<string, { from: number; to: number; start: number; landing: boolean }>(),
  );
  const sinking = useRef<{
    painting: Painting;
    parts: Part[];
    targets: Map<string, number>;
    start: number;
  } | null>(null);

  /** How the board is seen at relief `r`. */
  const viewAt = (r: number) => ({
    turn: withinTurn(turnNow.get()) * Math.min(1, Math.max(0, r / SQUARE_UP_BELOW)),
    relief: r,
  });

  const heightNow = (key: string, now: number) => {
    const rise = rises.current.get(key);
    const target = targets.current.get(key) ?? 0;
    if (!rise || !theme.current) return target;
    const t = (now - rise.start) / theme.current.melt;
    if (t >= 1) {
      rises.current.delete(key);
      return target;
    }
    return rise.from + (rise.to - rise.from) * meltSpring(t);
  };

  const requestDraw = () => {
    if (frameRequest.current) return;
    frameRequest.current = requestAnimationFrame(() => {
      frameRequest.current = 0;
      draw();
    });
  };

  const draw = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    const colors = theme.current;
    if (!canvas || !context || !colors) return;
    const { tiling, painting, hover, paint, cursor, showCursor } = latest.current;
    const now = performance.now();
    const r = reliefNow.get();
    const view = viewAt(r);
    const top = Math.max(0, ...targets.current.values());

    // How far up a block is: the relief, the front of the board trailing
    // while it rises.
    const depth = projectionOf(view, top).depth;
    const rising = reliefTarget.current - r;
    const raised = (key: string) => {
      if (rising <= 0) return Math.max(0, r);
      const cell = tiling.cell(key);
      if (!cell) return 0;
      const rank = Math.min(1, Math.max(0, 0.5 + depth(cell.center) / FRAME));
      return Math.max(0, r - STAGGER * rank * rising);
    };

    const pxPerUnit = canvas.width / FRAME;
    const hairline = 1 / pxPerUnit;
    context.setTransform(pxPerUnit, 0, 0, pxPerUnit, 0, 0);
    context.clearRect(0, 0, FRAME, FRAME);

    // Cells still landing, and how far: their parts are drawn as they come.
    const growing = new Map<string, number>();
    for (const [key, rise] of rises.current) {
      if (rise.landing) growing.set(key, meltSpring((now - rise.start) / colors.melt));
    }
    const current = sceneOf(
      tiling,
      painting,
      growing.size ? partsOf(tiling, painting, latest.current.melt, growing) : partsRef.current,
      (key) => heightNow(key, now) * raised(key),
      view,
      top,
    );
    scene.current = current;

    let animating = rises.current.size > 0;
    const sink = sinking.current;
    if (sink) {
      // A cleared picture sinks into the board, top of the frame first,
      // over the clear's own sweep.
      const { at } = current.projection;
      const progress = (key: string) => {
        const cell = tiling.cell(key);
        const delay = cell ? (at(cell.center, 0)[1] / FRAME) * colors.sweep : 0;
        return Math.min(1, Math.max(0, (now - sink.start - delay) / colors.evaporate));
      };
      const sunk = sceneOf(
        tiling,
        sink.painting,
        sink.parts,
        (key) => (sink.targets.get(key) ?? 0) * raised(key) * (1 - progress(key)),
        view,
        top,
      );
      drawScene(context, sunk, {
        hairline,
        gridColor: colors.grid,
        alphaOf: (key) => 1 - progress(key),
      });
      if (now - sink.start < colors.sweep + colors.evaporate) animating = true;
      else sinking.current = null;
      drawScene(context, current, { hairline, gridColor: null });
    } else {
      drawScene(context, current, { hairline, gridColor: colors.grid });
    }

    const outline = (key: string) => current.outline(key);
    if (hover) {
      const shape = outline(hover);
      if (shape) {
        context.globalAlpha = PREVIEW_OPACITY;
        context.fillStyle = paint ?? colors.surface;
        context.beginPath();
        shape.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
        context.closePath();
        context.fill();
        context.globalAlpha = 1;
      }
    }
    if (showCursor) {
      const shape = outline(cursor);
      if (shape) {
        context.strokeStyle = colors.focus;
        context.lineWidth = (colors.focusWidth * FRAME) / canvas.clientWidth;
        context.beginPath();
        shape.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
        context.closePath();
        context.stroke();
      }
    }
    if (animating) requestDraw();
  };

  // Heights follow the picture: a block painted, repainted or re-ranked in
  // relief rises (or settles) from where it stands to its colour's height.
  useEffect(() => {
    const now = performance.now();
    const next = new Map<string, number>();
    for (const [key, color] of Object.entries(input.painting)) {
      next.set(key, heights.get(color) ?? 0);
    }
    if (shown && !reducedMotion) {
      for (const [key, to] of next) {
        const landing = !targets.current.has(key);
        const from = landing ? 0 : heightNow(key, now);
        if (Math.abs(from - to) > 0.01) {
          rises.current.set(key, { from, to, start: now, landing });
        }
      }
    } else {
      rises.current.clear();
    }
    for (const key of rises.current.keys()) if (!next.has(key)) rises.current.delete(key);
    targets.current = next;
    requestDraw();
  }, [input.painting, input.tiling, heights]);

  // Anything else drawn changes: redraw.
  useEffect(requestDraw, [
    input.melt,
    input.hover,
    input.paint,
    input.cursor,
    input.showCursor,
    shown,
  ]);

  useMotionValueEvent(reliefNow, "change", (value) => {
    const visible = value > SHOWN_FROM;
    setShown(visible);
    // Laid flat, the board forgets its turn: raised again, it starts from
    // its first angle. Flat, any turn draws the same, so the jump is unseen.
    if (!visible && reliefTarget.current === 0 && turnedFromStart(turnTarget.current)) {
      turnTarget.current = TURN_START;
      turnNow.jump(TURN_START);
      setTurned(false);
    }
    requestDraw();
  });
  useMotionValueEvent(turnNow, "change", requestDraw);

  // The canvas matches the frame in device pixels; the theme's colours and
  // timings are read again when the theme changes.
  useEffect(() => {
    const frame = input.frame.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) return;
    theme.current = readTheme(frame);
    const resize = () => {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(frame.clientWidth * ratio);
      canvas.height = Math.round(frame.clientHeight * ratio);
      requestDraw();
    };
    resize();
    const sizes = new ResizeObserver(resize);
    sizes.observe(frame);
    const retheme = () => {
      theme.current = readTheme(frame);
      requestDraw();
    };
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", retheme);
    const themes = new MutationObserver(retheme);
    themes.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      sizes.disconnect();
      dark.removeEventListener("change", retheme);
      themes.disconnect();
      cancelAnimationFrame(frameRequest.current);
      frameRequest.current = 0;
    };
  }, [input.frame]);

  const spring = () => ({
    type: "spring" as const,
    visualDuration: (theme.current?.melt ?? 0) / 1000,
    bounce: VIEW_BOUNCE,
  });

  return {
    canvasRef,
    /** The relief the visitor set, 0 to 1. */
    relief,
    /** Whether the relief canvas is showing (the flat frame isn't). */
    shown,
    setRelief: (next: number) => {
      setReliefTarget(next);
      reliefTarget.current = next;
      if (reducedMotion) reliefNow.jump(next);
      else animate(reliefNow, next, spring());
    },
    /**
     * Turns the board on by a step. The turn stays within one revolution:
     * past half a turn it is counted the other way round (a jump of a
     * whole turn, which changes nothing on screen), so the board never
     * winds up turns it would unwind later.
     */
    turn: () => {
      let target = turnTarget.current + TURN_STEP;
      if (target > Math.PI) {
        target -= FULL_TURN;
        turnNow.jump(turnNow.get() - FULL_TURN);
      }
      turnTarget.current = target;
      setTurned(turnedFromStart(target));
      if (reducedMotion) turnNow.jump(target);
      else animate(turnNow, target, spring());
    },
    /** Whether the board is turned from its first angle. */
    turned,
    /**
     * Turns the board back to its first angle, the shortest way: first to
     * the same angle counted nearest the start (unseen), then round.
     */
    resetTurn: () => {
      turnNow.jump(TURN_START + withinTurn(turnNow.get() - TURN_START));
      turnTarget.current = TURN_START;
      setTurned(false);
      if (reducedMotion) turnNow.jump(TURN_START);
      else animate(turnNow, TURN_START, spring());
    },
    /** Quarter turns the board is turned, for arrow keys to follow it. */
    quarterTurns: () => Math.round(turnTarget.current / (Math.PI / 2)),
    /** The cell under a point of the frame, as the relief shows it. */
    pick: (point: Point) =>
      scene.current ? pickCell(latest.current.tiling, scene.current, point) : null,
    /** The cells under a stroke from one point of the frame to another. */
    cellsAlong: (from: Point, to: Point, into: Set<string>) => {
      if (!scene.current) return;
      const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / PICK_GAP));
      for (let step = 0; step <= steps; step++) {
        const point: Point = [
          from[0] + ((to[0] - from[0]) * step) / steps,
          from[1] + ((to[1] - from[1]) * step) / steps,
        ];
        const key = pickCell(latest.current.tiling, scene.current, point);
        if (key) into.add(key);
      }
    },
    /** How high a colour stands, as a share of the tallest: for its sound. */
    heightShare: (color: string) => (tallest ? (heights.get(color) ?? 0) / tallest : 0),
    /** A cleared picture sinks back into the board (not with motion reduced). */
    sink: (painting: Painting) => {
      if (reducedMotion || !shown) return;
      sinking.current = {
        painting,
        parts: partsRef.current,
        targets: new Map(targets.current),
        start: performance.now(),
      };
      requestDraw();
    },
    /** A picture brought back stops sinking. */
    stopSinking: () => {
      sinking.current = null;
    },
    /** The relief at full height, drawn into a canvas of the frame's size. */
    drawExport: (context: CanvasRenderingContext2D, scale: number) => {
      const { tiling, painting } = latest.current;
      const r = reliefNow.get();
      const view = viewAt(r);
      const top = Math.max(0, ...targets.current.values());
      const full = sceneOf(
        tiling,
        painting,
        partsRef.current,
        (key) => targets.current.get(key) ?? 0,
        view,
        top,
      );
      drawScene(context, full, { hairline: 1 / scale, gridColor: null });
    },
  };
}
