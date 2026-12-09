import React from "react";
import type { ShapeKind } from "./shapes";

// Drawn in a 24-unit box at the size and stroke of the site's 16px Lucide
// icons, like Grid Paint's cell glyphs.
const GLYPH_SIZE = 16;
const GLYPH_BOX = 24;
const GLYPH_STROKE = 2;

const GLYPHS: Record<ShapeKind, React.ReactNode> = {
  circle: <circle cx="12" cy="12" r="9" />,
  square: <rect x="3" y="3" width="18" height="18" rx="1" />,
  triangle: <path d="M12 3 21 21H3Z" />,
  half: <path d="M3 16.5a9 9 0 0 1 18 0Z" />,
  ring: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4.5" />
    </>
  ),
  cross: <path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z" />,
};

/** A shape's outline, for the shape switcher. */
function ShapeGlyph({ shape }: { shape: ShapeKind }) {
  return (
    <svg
      width={GLYPH_SIZE}
      height={GLYPH_SIZE}
      viewBox={`0 0 ${GLYPH_BOX} ${GLYPH_BOX}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={GLYPH_STROKE}
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[shape]}
    </svg>
  );
}

export default ShapeGlyph;
