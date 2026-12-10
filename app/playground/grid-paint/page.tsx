import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import GridPaint from "@/app/components/playground/GridPaint";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  title: "Grid Paint | Petar Marković",
  description:
    "A grid paint tool: drag across a frame tiled in squares, hexagons, triangles or diamonds, and every cell you cross fills with the color you picked.",
  path: "/playground/grid-paint",
});

// The board fills the window, like Poster Studio, so it brings its own
// title, back link and source link rather than the showcase scaffold's.
export default function GridPaintPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <GridPaint />
    </PageShell>
  );
}
