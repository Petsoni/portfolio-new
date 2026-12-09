// The sixteen blend modes of the W3C Compositing spec (the same set as CSS
// mix-blend-mode), grouped the way image editors list them. A stroke's
// mode decides how its color mixes with the paint already under it.

export const BLEND_GROUPS = [
  { label: "Normal", modes: [{ id: "normal", label: "Normal" }] },
  {
    label: "Darken",
    modes: [
      { id: "darken", label: "Darken" },
      { id: "multiply", label: "Multiply" },
      { id: "color-burn", label: "Color burn" },
    ],
  },
  {
    label: "Lighten",
    modes: [
      { id: "lighten", label: "Lighten" },
      { id: "screen", label: "Screen" },
      { id: "color-dodge", label: "Color dodge" },
    ],
  },
  {
    label: "Contrast",
    modes: [
      { id: "overlay", label: "Overlay" },
      { id: "soft-light", label: "Soft light" },
      { id: "hard-light", label: "Hard light" },
    ],
  },
  {
    label: "Inversion",
    modes: [
      { id: "difference", label: "Difference" },
      { id: "exclusion", label: "Exclusion" },
    ],
  },
  {
    label: "Component",
    modes: [
      { id: "hue", label: "Hue" },
      { id: "saturation", label: "Saturation" },
      { id: "color", label: "Color" },
      { id: "luminosity", label: "Luminosity" },
    ],
  },
] as const;

type BlendEntry = (typeof BLEND_GROUPS)[number]["modes"][number];

export type BlendMode = BlendEntry["id"];

const ALL = BLEND_GROUPS.flatMap(
  (group): readonly BlendEntry[] => group.modes,
);

export const BLEND_MODES: BlendMode[] = ALL.map((mode) => mode.id);

export const blendLabel = (mode: BlendMode) =>
  ALL.find((entry) => entry.id === mode)!.label;

/** The mode's number in the composite shader. */
export const blendIndex = (mode: BlendMode) => BLEND_MODES.indexOf(mode);

// Each mode as B(b, s): b is the backdrop (the paint already there), s the
// stroke's color, both in [0, 1]. Straight from the spec's formulas.
const FORMULAS: Record<BlendMode, string> = {
  normal: "s",
  darken: "min(b, s)",
  multiply: "b * s",
  "color-burn": "vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b))",
  lighten: "max(b, s)",
  screen: "screen(b, s)",
  "color-dodge": "vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b))",
  // Overlay is hard light with the roles swapped: the backdrop decides.
  overlay: "hardLight(s, b)",
  "soft-light": "softLight(b, s)",
  "hard-light": "hardLight(b, s)",
  difference: "abs(b - s)",
  exclusion: "b + s - 2.0 * b * s",
  hue: "setLum(setSat(s, sat(b)), lum(b))",
  saturation: "setLum(setSat(b, sat(s)), lum(b))",
  color: "setLum(s, lum(b))",
  luminosity: "setLum(b, lum(s))",
};

/** GLSL for `vec3 blend(int mode, vec3 b, vec3 s)`, cases in BLEND_MODES order. */
export const BLEND_GLSL = /* glsl */ `
vec3 screen(vec3 b, vec3 s) { return b + s - b * s; }

vec3 hardLight(vec3 b, vec3 s) {
  return mix(b * 2.0 * s, screen(b, 2.0 * s - 1.0), step(0.5, s));
}

vec3 softLight(vec3 b, vec3 s) {
  vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
  vec3 darker = b - (1.0 - 2.0 * s) * b * (1.0 - b);
  vec3 lighter = b + (2.0 * s - 1.0) * (d - b);
  return mix(darker, lighter, step(0.5, s));
}

float dodge(float b, float s) {
  if (b <= 0.0) return 0.0;
  if (s >= 1.0) return 1.0;
  return min(1.0, b / (1.0 - s));
}

float burn(float b, float s) {
  if (b >= 1.0) return 1.0;
  if (s <= 0.0) return 0.0;
  return 1.0 - min(1.0, (1.0 - b) / s);
}

float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }

vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-5);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-5);
  return c;
}

vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }

float sat(vec3 c) {
  return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
}

vec3 setSat(vec3 c, float s) {
  float high = max(max(c.r, c.g), c.b);
  float low = min(min(c.r, c.g), c.b);
  return high > low ? (c - low) * s / (high - low) : vec3(0.0);
}

vec3 blend(int mode, vec3 b, vec3 s) {
  switch (mode) {
${BLEND_MODES.map(
  (mode, index) => `    case ${index}: return ${FORMULAS[mode]};`,
).join("\n")}
  }
  return s;
}
`;
