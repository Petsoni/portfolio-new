import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import ComponentShowcase from "@/app/components/playground/ComponentShowcase";
import GridPaint from "@/app/components/playground/GridPaint";
import { pageMetadata } from "@/lib/metadata";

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
