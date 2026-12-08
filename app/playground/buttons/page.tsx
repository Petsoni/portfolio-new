import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import ButtonsDemo from "@/app/components/playground/ButtonsDemo";
import ComponentShowcase from "@/app/components/playground/ComponentShowcase";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  title: "Buttons | Petar Marković",
  description:
    "A tactile button set: buttons that press the instant the pointer goes down, let go when it is dragged away and spring back on release, with satin faces and a glowing spotlight.",
  path: "/playground/buttons",
});

export default function ButtonsPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <ComponentShowcase
        title="Buttons"
        sourcePath="app/components/playground/Button.tsx"
        description="A button set built around the press. Each button sinks the instant
          it is pressed, lets go if you drag away, and springs back when you
          release. The solid button wears a satin face; the spotlight adds a
          breathing glow and sparks. Pin a state with the switcher, or press
          Publish to watch it load."
      >
        <ButtonsDemo />
      </ComponentShowcase>
    </PageShell>
  );
}
