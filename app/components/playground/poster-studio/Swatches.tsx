"use client";

import React, { useId } from "react";
import { Plus } from "lucide-react";

interface SwatchesProps<Id extends string> {
  /** The row's visible caption, and the radio group's name. */
  legend: string;
  swatches: readonly { id: Id; label: string }[];
  /** Each swatch's token, for its dot before the palette resolves. */
  token: (id: Id | "custom") => string;
  /** The swatch tokens as #rrggbb, once resolved. */
  colors: Record<Id | "custom", string> | null;
  /** The color in use, #rrggbb. */
  value: string | null;
  /** The custom swatch's last pick, if any. */
  customColor: string | null;
  customLabel: string;
  onPick: (color: string, custom: boolean) => void;
}

/**
 * A row of color swatches: radios over token dots, and a last swatch that
 * opens the native color picker. A swatch shows picked when its color is
 * the one in use; any other color picks the custom one.
 */
function Swatches<Id extends string>({
  legend,
  swatches,
  token,
  colors,
  value,
  customColor,
  customLabel,
  onPick,
}: SwatchesProps<Id>) {
  const name = useId();
  const custom =
    Boolean(colors && value) &&
    !swatches.some((swatch) => colors![swatch.id] === value);
  const customDot = (custom && value) || customColor || colors?.custom;

  return (
    <fieldset className="poster-studio-swatches">
      <legend className="poster-studio-caption">{legend}</legend>
      {swatches.map(({ id, label }) => (
        <label key={id} className="poster-studio-swatch">
          <input
            type="radio"
            name={name}
            value={id}
            checked={Boolean(colors) && colors![id] === value}
            onChange={() => colors && onPick(colors[id], false)}
            className="poster-studio-swatch-input"
          />
          <span
            className="poster-studio-swatch-dot"
            style={{ background: `var(${token(id)})` }}
          />
          <span className="sr-only">{label}</span>
        </label>
      ))}
      <label
        className="poster-studio-swatch"
        data-selected={custom || undefined}
      >
        {customDot && (
          <input
            type="color"
            className="poster-studio-swatch-input"
            value={customDot}
            onClick={() => onPick(customDot, true)}
            onChange={(event) => onPick(event.target.value, true)}
          />
        )}
        <span
          className="poster-studio-swatch-dot"
          style={{ background: customDot ?? `var(${token("custom")})` }}
        >
          <span className="poster-studio-swatch-badge">
            <Plus aria-hidden="true" />
          </span>
        </span>
        <span className="sr-only">{customLabel}</span>
      </label>
    </fieldset>
  );
}

export default Swatches;
