import type { Metadata } from "next";
import PageShell from "@/app/components/PageShell";
import UiSounds from "@/app/components/UiSounds";
import ComponentShowcase from "@/app/components/playground/ComponentShowcase";
import Dropdown from "@/app/components/playground/Dropdown";
import ShowcaseStage from "@/app/components/playground/ShowcaseStage";
import { pageMetadata } from "@/lib/metadata";

const dropdownOptions = [
  "Software Development",
  "Product Design",
  "Data & Analytics",
  "Marketing",
  "Customer Support",
];

export const metadata: Metadata = pageMetadata({
  title: "Dropdown | Petar Marković",
  description:
    "An animated, keyboard-accessible select built with Motion from a two-state Figma design.",
  path: "/playground/dropdown",
});

export default function DropdownPage() {
  return (
    <PageShell>
      <UiSounds hover={false} />
      <ComponentShowcase
        title="Dropdown"
        sourcePath="app/components/playground/Dropdown.tsx"
        description="An animated select. The closed pill expands into a soft panel,
          the options stagger in with a blur, and it's fully keyboard-accessible."
      >
        <ShowcaseStage>
          <Dropdown label="Discipline" options={dropdownOptions} />
        </ShowcaseStage>
      </ComponentShowcase>
    </PageShell>
  );
}
