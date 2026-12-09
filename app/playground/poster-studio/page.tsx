import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import PosterStudio from "@/app/components/playground/poster-studio/PosterStudio";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  title: "Poster Studio | Petar Marković",
  description:
    "A poster maker drawn in WebGL: brushes that answer to pressure, shapes to lay out, ready-made layouts to start from, and sixteen blend modes that decide how every mark mixes with what it crosses.",
  path: "/playground/poster-studio",
});

// The studio fills the window, so it brings its own title, back link and
// source link rather than the showcase scaffold's.
export default function PosterStudioPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <PosterStudio />
    </PageShell>
  );
}
