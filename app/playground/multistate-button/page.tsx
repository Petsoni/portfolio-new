import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import ComponentShowcase from "@/app/components/playground/ComponentShowcase";
import MultistateButtonDemo from "@/app/components/playground/MultistateButtonDemo";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  title: "Multistate Button | Petar Marković",
  description:
    "A four-state generate button: a square grid rings it at rest, floods it while it works, and ripples green on success or red on error.",
  path: "/playground/multistate-button",
});

export default function MultistateButtonPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <ComponentShowcase
        title="Multistate Button"
        sourcePath="app/components/playground/MultistateButton.tsx"
        description="A generate button with four states. A square grid rings it at rest
          and floods it while the work runs; success ripples outward in green,
          error collapses inward in red. Pin a state with the switcher, or
          click the button to run the full flow."
      >
        <MultistateButtonDemo />
      </ComponentShowcase>
    </PageShell>
  );
}
