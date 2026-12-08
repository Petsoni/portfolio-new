import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import ComponentShowcase from "@/app/components/playground/ComponentShowcase";
import GridPaint from "@/app/components/playground/GridPaint";
import { pageMetadata } from "@/lib/metadata";

// How the demo is built, drafted from the implementation.
// TODO(petar): review the wording.
const notes = [
  {
    label: "Technique",
    text: "One SVG: the painted cells, then every cell’s outline as a single path over them, so the grid stays readable across the paint. Each tiling is plain geometry (squares, pointy-top hexagons in offset rows, equilateral triangles, 2:1 diamonds) and finds the cell under a point by formula, not by hit-testing elements. A drag is sampled every quarter cell along the pointer’s path, coalesced events included, so a fast stroke leaves no gaps. Every shape keeps the square cell’s area at a given density, and switching grids resamples the picture: each new cell takes the color under its center.",
  },
  {
    label: "Timing",
    text: "A painted cell lands like a stamp: 150ms ease-out, growing from 60% scale as it fades in. Repainting a cell in another color changes it at once. The picked swatch’s ring fades in over 200ms.",
  },
  {
    label: "Interruption",
    text: "The pointer is captured for the whole stroke, so it can leave the frame and come back. Each stroke, each grid change that moves the picture, and Clear are one step in a 50-step undo history, so Clear asks for no confirmation; undo brings back the grid with the picture.",
  },
  {
    label: "Reduced motion",
    text: "Cells appear without the stamp.",
  },
  {
    label: "Accessibility",
    text: "The frame is a focusable region with its instructions attached. The arrow keys step a cursor from cell to cell in every tiling, Space or Enter paints, Shift with an arrow paints as it moves, and a status region reads out the column, the row and what changed. The swatches are native radios in a fieldset and the custom color is the native color input. Undo and Clear hand focus to the frame when they disable themselves. Right-drag, or a pen’s eraser end, erases.",
  },
];

export const metadata: Metadata = pageMetadata({
  title: "Grid Paint | Petar Marković",
  description:
    "A grid paint tool: drag across a frame tiled in squares, hexagons, triangles or diamonds, and every cell you cross fills with the color you picked.",
  path: "/playground/grid-paint",
});

export default function GridPaintPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <ComponentShowcase
        title="Grid Paint"
        notes={notes}
        sourcePath="app/components/playground/GridPaint.tsx"
        description="A paint frame on a grid. Drag across it and every cell you
          cross fills with color. Pick the cell shape and density on the
          right, or mix your own color; switch grids mid-picture and the
          painting moves into the new cells."
      >
        <GridPaint />
      </ComponentShowcase>
    </PageShell>
  );
}
