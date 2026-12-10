// ---------------------------------------------------------------------------
// Grid Paint's sounds. Each one is made for what it answers: paint lands as
// a note (a crisp stamp on sharp cells, a wet bloop once they melt) pitched
// by how high on the frame it is, the eraser scrubs, the shapes play in the
// waveform they're named for, the grain clicks higher as it gets finer. In
// relief a block knocks like wood as it lands, the board slides as it
// turns. Undo, Clear and Download borrow the Core patch's undo, whoosh and
// save.
//
// Like every sound on the site they are silent unless the visitor has
// turned sound on, and they play through "@web-kits/audio" (not "/react"),
// the entry whose AudioContext useUiSounds unlocks.
// ---------------------------------------------------------------------------

import { defineSound, type SoundDefinition } from "@web-kits/audio";
import { save, slide, slideDown, undo, whoosh } from "@/.web-kits/core";
import { isSoundEnabled } from "@/app/sound-preference";
import { FRAME, type Point, type Shape } from "./grid-geometry";

// The notes paint plays: the major pentatonic, which no two notes in a row
// can make sour, over NOTE_COUNT steps (two octaves) from the frame's
// bottom to its top. Semitones above the sound's own pitch.
const PENTATONIC = [0, 2, 4, 7, 9];
const OCTAVE = 12;
const NOTE_COUNT = 10;
const CENTS_PER_SEMITONE = 100;
// How far a note sits towards its side of the frame: the left and right
// edges pan this much, a hint of place rather than a jump between ears.
const PAN_WIDTH = 0.5;
// A stroke across many cells plays a note at most this often, so a fast
// drag runs up a scale instead of piling voices into a buzz.
const NOTE_GAP_MS = 32;

/** The detune, in cents, of the `step`th note of the scale. */
function noteCents(step: number) {
  const octave = Math.floor(step / PENTATONIC.length);
  const degree = PENTATONIC[step % PENTATONIC.length];
  return (degree + octave * OCTAVE) * CENTS_PER_SEMITONE;
}

/** Pitch by height, pan by side: where on the frame a cell is, heard. */
function placeOf([x, y]: Point) {
  const step = Math.min(NOTE_COUNT - 1, Math.floor((1 - y / FRAME) * NOTE_COUNT));
  return {
    detune: noteCents(Math.max(0, step)),
    pan: (x / FRAME) * 2 * PAN_WIDTH - PAN_WIDTH,
  };
}

type PlayOptions = Parameters<ReturnType<typeof defineSound>>[0];
const voices = new Map<SoundDefinition, ReturnType<typeof defineSound>>();

/** A sound's play function: bound on first use, silent while sound is off. */
const play = (definition: SoundDefinition) => (options?: PlayOptions) => {
  if (!isSoundEnabled()) return;
  let voice = voices.get(definition);
  if (!voice) voices.set(definition, (voice = defineSound(definition)));
  voice(options);
};

// --- Painting ---------------------------------------------------------------

// A sharp cell lands like a stamp: a short, dry knock with a little FM bite.
const stamp: SoundDefinition = {
  source: { type: "sine", frequency: 330, fm: { ratio: 0.5, depth: 60 } },
  envelope: { attack: 0, decay: 0.045, sustain: 0, release: 0.015 },
  gain: 0.18,
};

// A melted cell lands wet: a bloop that bends up an octave, a bubble
// surfacing.
const bloop: SoundDefinition = {
  source: { type: "sine", frequency: { start: 196, end: 392 } },
  envelope: { attack: 0, decay: 0.08, sustain: 0, release: 0.025 },
  gain: 0.2,
};

// The eraser rubs: a dab of pink noise through a narrow band.
const scrub: SoundDefinition = {
  source: { type: "noise", color: "pink" },
  filter: { type: "bandpass", frequency: 1800, resonance: 1.4 },
  envelope: { attack: 0.002, decay: 0.045, sustain: 0, release: 0.015 },
  gain: 0.1,
};

// In relief, paint stacks a block: a woodblock knock, its FM partial
// inharmonic like struck wood, a note higher the higher the block stands.
const knock: SoundDefinition = {
  source: { type: "sine", frequency: 392, fm: { ratio: 2.4, depth: 260 } },
  envelope: { attack: 0, decay: 0.06, sustain: 0, release: 0.02 },
  gain: 0.16,
};

/** How paint lands: on sharp cells, melted ones, or as blocks in relief. */
export type PaintVoice = "stamp" | "bloop" | "knock";
const PAINT_VOICES: Record<PaintVoice, SoundDefinition> = { stamp, bloop, knock };

let lastNoteAt = -Infinity;

/**
 * Paint landing on the cell centred at `at`. A stamp or a bloop is pitched
 * by how high on the frame the cell is; a knock by `rise`, how high its
 * block stands as a share of the tallest.
 */
export function playPaint(at: Point, voice: PaintVoice, rise = 0) {
  const now = performance.now();
  if (now - lastNoteAt < NOTE_GAP_MS) return;
  lastNoteAt = now;
  const place = placeOf(at);
  const detune =
    voice === "knock" ? noteCents(Math.round(rise * (NOTE_COUNT - 1))) : place.detune;
  play(PAINT_VOICES[voice])({ detune, pan: place.pan });
}

/** Paint rubbed off the cell centred at `at`. */
export function playErase(at: Point) {
  const now = performance.now();
  if (now - lastNoteAt < NOTE_GAP_MS) return;
  lastNoteAt = now;
  play(scrub)({ pan: placeOf(at).pan });
}

// --- The panel --------------------------------------------------------------

// Picking a colour dips the brush: a short drop, pitched a step up the
// scale for each swatch along the row.
const dip: SoundDefinition = {
  source: { type: "sine", frequency: { start: 784, end: 523 } },
  envelope: { attack: 0, decay: 0.05, sustain: 0, release: 0.015 },
  gain: 0.14,
};

/** The `index`th swatch picked. */
export function playSwatch(index: number) {
  play(dip)({ detune: noteCents(index) });
}

/** A tool picked: the brush answers with paint, the eraser with a rub. */
export function playTool(tool: "brush" | "eraser", voice: PaintVoice) {
  if (tool === "eraser") play(scrub)();
  else play(PAINT_VOICES[voice])({ detune: noteCents(NOTE_COUNT / 2) });
}

// A new cell shape re-tiles the picture: three notes settling downwards, in
// the waveform the shape is named for (a hexagon, the roundest, in a sine;
// a diamond, the sharpest, in a sawtooth), softened through a lowpass.
const SHAPE_WAVE: Record<Shape, "square" | "sine" | "triangle" | "sawtooth"> = {
  square: "square",
  hexagon: "sine",
  triangle: "triangle",
  diamond: "sawtooth",
};
const SETTLE_NOTES = [1047, 784, 659];
const SETTLE_GAP_S = 0.035;
const shapeSounds = Object.fromEntries(
  Object.entries(SHAPE_WAVE).map(([shape, type]) => [
    shape,
    {
      layers: SETTLE_NOTES.map((frequency, index) => ({
        source: { type, frequency },
        filter: { type: "lowpass", frequency: 2400 },
        envelope: { attack: 0, decay: 0.06, sustain: 0, release: 0.02 },
        delay: index * SETTLE_GAP_S,
        gain: type === "sine" ? 0.14 : 0.07,
      })),
    } as SoundDefinition,
  ]),
) as Record<Shape, SoundDefinition>;

export function playShape(shape: Shape) {
  play(shapeSounds[shape])();
}

// A new grain is one click, as high as the grain is fine: an octave up
// from coarse to medium, another to fine.
const GRAIN_OCTAVES = { coarse: 0, medium: 1, fine: 2 } as const;
const grain: SoundDefinition = {
  source: { type: "sine", frequency: 440, fm: { ratio: 0.5, depth: 50 } },
  envelope: { attack: 0, decay: 0.04, sustain: 0, release: 0.012 },
  gain: 0.16,
};

export function playDensity(density: keyof typeof GRAIN_OCTAVES) {
  play(grain)({ detune: GRAIN_OCTAVES[density] * OCTAVE * CENTS_PER_SEMITONE });
}

// The melt drips as it passes each tenth, a semitone lower each time:
// thicker paint, a lower drip.
const MELT_STEPS = 10;
const drip: SoundDefinition = {
  source: { type: "sine", frequency: { start: 1319, end: 880 } },
  envelope: { attack: 0, decay: 0.035, sustain: 0, release: 0.012 },
  gain: 0.1,
};

/** Which tenth of the melt `melt` (0 to 1) is in: a drip plays on a change. */
export const meltStep = (melt: number) => Math.round(melt * MELT_STEPS);

export function playMelt(step: number) {
  play(drip)({ detune: -step * CENTS_PER_SEMITONE });
}

// The relief knocks as it passes each tenth, a semitone higher each time:
// the blocks rising, the opposite of the melt's falling drip.
const RELIEF_STEPS = 10;
const rising: SoundDefinition = {
  source: { type: "sine", frequency: 523, fm: { ratio: 2.4, depth: 120 } },
  envelope: { attack: 0, decay: 0.03, sustain: 0, release: 0.01 },
  gain: 0.1,
};

/** Which tenth of the relief `relief` (0 to 1) is in. */
export const reliefStep = (relief: number) => Math.round(relief * RELIEF_STEPS);

export function playRelief(step: number) {
  play(rising)({ detune: step * CENTS_PER_SEMITONE });
}

// Turning the board slides it round: the Core patch's slide, a sweep of
// filtered noise rising. Turning it back home is its slide-down, the same
// sweep falling.
export const playTurn = play(slide);
export const playTurnBack = play(slideDown);

export const playUndo = play(undo);
export const playClear = play(whoosh);
export const playDownload = play(save);
