// The poster's colors. Every swatch is a token: the paints are Grid
// Paint's (--paint-<id>), the papers the studio's own (--poster-paper-<id>).
// They are read once in the browser, as #rrggbb, which is what strokes,
// shapes and paper are drawn in and the only form a color input takes.

export const PAINTS = [
  { id: "ink", label: "Ink" },
  { id: "chalk", label: "Chalk" },
  { id: "red", label: "Red" },
  { id: "ember", label: "Ember" },
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "pink", label: "Pink" },
] as const;

export const PAPERS = [
  { id: "cream", label: "Cream" },
  { id: "newsprint", label: "Newsprint" },
  { id: "ink", label: "Ink" },
  { id: "ember", label: "Ember" },
  { id: "cobalt", label: "Cobalt" },
  { id: "lemon", label: "Lemon" },
] as const;

export type PaintId = (typeof PAINTS)[number]["id"];
export type PaperId = (typeof PAPERS)[number]["id"];

export interface Palette {
  paints: Record<PaintId | "custom", string>;
  papers: Record<PaperId | "custom", string>;
}

export const paintToken = (id: PaintId | "custom") => `--paint-${id}`;
export const paperToken = (id: PaperId | "custom") => `--poster-paper-${id}`;

/** The swatch tokens as #rrggbb. A canvas normalises any CSS color. */
export function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const context = document.createElement("canvas").getContext("2d")!;
  const read = (token: string) => {
    context.fillStyle = style.getPropertyValue(token).trim();
    return context.fillStyle;
  };
  const table = <Id extends string>(ids: readonly Id[], token: (id: Id) => string) =>
    Object.fromEntries(ids.map((id) => [id, read(token(id))])) as Record<Id, string>;
  return {
    paints: table([...PAINTS.map((paint) => paint.id), "custom" as const], paintToken),
    papers: table([...PAPERS.map((paper) => paper.id), "custom" as const], paperToken),
  };
}

/** Relative luminance of #rrggbb, 0–1 (sRGB, roughly). */
export function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(
    (at) => parseInt(hex.slice(at, at + 2), 16) / 255,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
