// Color conversions for the color picker. The poster stores #rrggbb; the
// picker works in HSV, the model its square and hue strip draw, and shows
// a color as hex, RGB or HSL.

/** Hue 0–360, saturation and value 0–100. */
export interface Hsv {
  h: number;
  s: number;
  v: number;
}

export type Rgb = [r: number, g: number, b: number];

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Typed hex to #rrggbb: three or six digits, with or without the hash.
 * Anything else is null.
 */
export function parseHex(text: string) {
  const match = HEX.exec(text.trim());
  if (!match) return null;
  const digits =
    match[1].length === 3
      ? [...match[1]].map((digit) => digit + digit).join("")
      : match[1];
  return `#${digits.toLowerCase()}`;
}

export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
}

export function rgbToHex(rgb: Rgb) {
  return `#${rgb
    .map((channel) => Math.round(clamp(channel, 0, 255)).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const sat = s / 100;
  const val = v / 100;
  const at = (n: number) => {
    const k = (n + h / 60) % 6;
    return val - val * sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [at(5), at(3), at(1)].map((channel) => channel * 255) as Rgb;
}

/** The hue is null for a gray, which has none: the caller keeps its own. */
export function rgbToHsv([r, g, b]: Rgb): Omit<Hsv, "h"> & { h: number | null } {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const chroma = max - Math.min(red, green, blue);
  let h: number | null = null;
  if (chroma > 0) {
    if (max === red) h = ((green - blue) / chroma + 6) % 6;
    else if (max === green) h = (blue - red) / chroma + 2;
    else h = (red - green) / chroma + 4;
    h *= 60;
  }
  return { h, s: max === 0 ? 0 : (chroma / max) * 100, v: max * 100 };
}

export const hsvToHex = (hsv: Hsv) => rgbToHex(hsvToRgb(hsv));

/**
 * #rrggbb to HSV, keeping `hue` where the color has none (a gray), so
 * dragging into the square's gray edge doesn't lose the hue strip's place.
 */
export function hexToHsv(hex: string, hue = 0): Hsv {
  const hsv = rgbToHsv(hexToRgb(hex));
  return { ...hsv, h: hsv.h ?? hue };
}

/** Hue 0–360, saturation and lightness 0–100. */
export interface Hsl {
  h: number;
  s: number;
  l: number;
}

/** The same color with HSL's lightness in place of HSV's value. */
export function hsvToHsl({ h, s, v }: Hsv): Hsl {
  const sat = s / 100;
  const val = v / 100;
  const l = val * (1 - sat / 2);
  const hslSat = l === 0 || l === 1 ? 0 : (val - l) / Math.min(l, 1 - l);
  return { h, s: hslSat * 100, l: l * 100 };
}

export function hslToHsv({ h, s, l }: Hsl): Hsv {
  const sat = s / 100;
  const light = l / 100;
  const v = light + sat * Math.min(light, 1 - light);
  return { h, s: v === 0 ? 0 : 2 * (1 - light / v) * 100, v: v * 100 };
}

/** #rrggbb as the field shows it: six capitals, no hash. */
export const hexLabel = (hex: string) => hex.slice(1).toUpperCase();
