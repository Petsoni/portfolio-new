"use client";

import React, { useId, useState, useSyncExternalStore } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Pipette } from "lucide-react";
import { IconButton } from "../Button";
import {
  hexLabel,
  hexToHsv,
  hexToRgb,
  hslToHsv,
  hsvToHex,
  hsvToHsl,
  parseHex,
  rgbToHex,
  type Hsv,
  type Rgb,
} from "./color";

// Wide, the picker opens beside the inspector, over the poster's side of
// the window, as Figma's does: clear of the panel's padding (16) and
// border (1) and the studio's gap (12). Stacked, the panel spans the
// window, so the picker opens under the field like the brush and blend
// menus, the same distance below.
const SIDE_OFFSET = 29;
const STACKED_OFFSET = 8;
const COLLISION_PADDING = 16;
// Mirrors $stack-below in PosterStudio.scss.
const STACKED_QUERY = "(max-width: 1024px)";
// The arrow keys move the square's thumb this far, with Shift ten times as
// far, in percent.
const KEY_STEP = 1;
const KEY_STEP_LARGE = 10;
const ICON_SIZE = 16;

const FORMATS = [
  { value: "hex", label: "Hex" },
  { value: "rgb", label: "RGB" },
  { value: "hsl", label: "HSL" },
] as const;
type Format = (typeof FORMATS)[number]["value"];

const RGB_LABELS = ["Red", "Green", "Blue"] as const;

// Chromium's screen color sampler; not in every browser, nor in TS's DOM
// types yet.
type EyeDropperConstructor = new () => {
  open: () => Promise<{ sRGBHex: string }>;
};
const eyeDropper = () =>
  (window as unknown as { EyeDropper?: EyeDropperConstructor }).EyeDropper;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function subscribeStacked(onChange: () => void) {
  const query = matchMedia(STACKED_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Whether the studio's panels stack, as PosterStudio.scss lays them out. */
const useStacked = () =>
  useSyncExternalStore(
    subscribeStacked,
    () => matchMedia(STACKED_QUERY).matches,
    () => false,
  );

/** A color with its opacity, for a chip to show over the checkerboard. */
function chipFill(hex: string, alpha = 1) {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

/**
 * A text box over a hex color the owner keeps. Six digits land as they
 * are typed; three wait for Enter or for focus to leave, since they may be
 * the start of six. Whatever doesn't read as a color is put back.
 */
function HexInput({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string | null;
  onChange: (hex: string) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const hex = draft === null ? null : parseHex(draft);
    if (hex && hex !== value) onChange(hex);
    setDraft(null);
  };
  return (
    <input
      type="text"
      className="poster-color-input"
      aria-label={label}
      value={draft ?? (value ? hexLabel(value) : "")}
      disabled={disabled}
      maxLength={7}
      spellCheck={false}
      autoComplete="off"
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const hex = text.replace("#", "").length === 6 ? parseHex(text) : null;
        if (hex) onChange(hex);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

/**
 * A number box over a value the owner keeps: a number in range lands as
 * it is typed (or stepped with the arrow keys); one out of range is
 * clamped when focus leaves.
 */
function NumberInput({
  label,
  value,
  max,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = Math.round(value);
  const commit = () => {
    const typed = draft === null || draft === "" ? NaN : Number(draft);
    if (Number.isFinite(typed)) {
      const next = Math.round(clamp(typed, 0, max));
      if (next !== shown) onChange(next);
    }
    setDraft(null);
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      className="poster-color-input"
      aria-label={label}
      min={0}
      max={max}
      step={1}
      value={draft ?? String(shown)}
      disabled={disabled}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const typed = event.target.valueAsNumber;
        if (Number.isFinite(typed) && typed >= 0 && typed <= max) onChange(typed);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

/** An opacity box, 0–100, with its percent sign. */
function PercentInput(props: {
  value: number;
  onChange: (opacity: number) => void;
  disabled?: boolean;
}) {
  return (
    <span className="poster-color-percent">
      <NumberInput
        label="Opacity"
        max={100}
        value={props.value * 100}
        onChange={(percent) => props.onChange(percent / 100)}
        disabled={props.disabled}
      />
      <span aria-hidden="true">%</span>
    </span>
  );
}

/**
 * Saturation across, brightness up: a square in the color's hue, with a
 * thumb to drag. There is no HTML control for a plane, so it is a slider
 * by ARIA, the arrow keys moving the thumb.
 */
function ColorArea({ hsv, onChange }: { hsv: Hsv; onChange: (hsv: Hsv) => void }) {
  const pick = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onChange({
      ...hsv,
      s: clamp((event.clientX - box.left) / box.width, 0, 1) * 100,
      v: (1 - clamp((event.clientY - box.top) / box.height, 0, 1)) * 100,
    });
  };
  const saturation = Math.round(hsv.s);
  const brightness = Math.round(hsv.v);
  return (
    <div
      className="poster-color-area"
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={saturation}
      aria-valuetext={`Saturation ${saturation}%, brightness ${brightness}%`}
      style={
        {
          "--hue": hsv.h,
          "--saturation": hsv.s,
          "--brightness": hsv.v,
          "--thumb-fill": hsvToHex(hsv),
        } as React.CSSProperties
      }
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus({ preventScroll: true });
        pick(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event);
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
        const move = (
          {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, step],
            ArrowDown: [0, -step],
          } as Record<string, [number, number]>
        )[event.key];
        if (!move) return;
        event.preventDefault();
        onChange({
          ...hsv,
          s: clamp(hsv.s + move[0], 0, 100),
          v: clamp(hsv.v + move[1], 0, 100),
        });
      }}
    >
      <span className="poster-color-area-thumb" />
    </div>
  );
}

interface ColorPickerProps<Id extends string> {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  opacity?: number;
  onOpacityChange?: (opacity: number) => void;
  format: Format;
  onFormatChange: (format: Format) => void;
  swatchesLabel: string;
  swatches: readonly { id: Id; label: string }[];
  token: (id: Id) => string;
  colors: Record<Id, string> | null;
}

/**
 * The picker, laid out as Figma's: the square, the eyedropper beside the
 * hue and opacity strips, the color as hex, RGB or HSL, and the palette's
 * swatches. It works in HSV, and keeps its own hue while the color is a
 * gray (which has none), so dragging through the square's gray edge
 * doesn't throw the hue away.
 */
function ColorPicker<Id extends string>({
  label,
  value,
  onChange,
  opacity,
  onOpacityChange,
  format,
  onFormatChange,
  swatchesLabel,
  swatches,
  token,
  colors,
}: ColorPickerProps<Id>) {
  const name = useId();
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  // A color from elsewhere (a swatch, an undo, another selection) takes
  // over from the picker's own, keeping its hue for a gray.
  const current = hsvToHex(hsv) === value ? hsv : hexToHsv(value, hsv.h);
  const change = (next: Hsv) => {
    setHsv(next);
    onChange(hsvToHex(next));
  };
  const rgb = hexToRgb(value);
  const hsl = hsvToHsl(current);
  const EyeDropper = eyeDropper();
  const hue = Math.round(current.h);

  return (
    <>
      <ColorArea hsv={current} onChange={change} />

      <div className="poster-color-strips">
        {EyeDropper && (
          <IconButton
            variant="ghost"
            icon={Pipette}
            aria-label="Pick a color from the screen"
            className="poster-color-eyedropper"
            onClick={() => {
              new EyeDropper()
                .open()
                .then(({ sRGBHex }) => {
                  const hex = parseHex(sRGBHex);
                  if (hex) change(hexToHsv(hex, current.h));
                })
                // Escape, or a click away, cancels the sampler.
                .catch(() => {});
            }}
          />
        )}
        <input
          type="range"
          className="poster-color-strip poster-color-hue"
          aria-label="Hue"
          aria-valuetext={`${hue}°`}
          min={0}
          max={360}
          step={1}
          value={hue}
          style={{ "--thumb-fill": hsvToHex({ h: current.h, s: 100, v: 100 }) } as React.CSSProperties}
          onChange={(event) => change({ ...current, h: event.target.valueAsNumber })}
        />
        {opacity !== undefined && onOpacityChange && (
          <input
            type="range"
            className="poster-color-strip poster-color-alpha"
            aria-label="Opacity"
            aria-valuetext={`${Math.round(opacity * 100)}%`}
            min={0}
            max={100}
            step={1}
            value={Math.round(opacity * 100)}
            style={
              {
                "--strip-color": chipFill(value),
                "--thumb-fill": chipFill(value, opacity),
              } as React.CSSProperties
            }
            onChange={(event) => onOpacityChange(event.target.valueAsNumber / 100)}
          />
        )}
      </div>

      <div className="poster-color-values">
        <span className="poster-color-format">
          <select
            className="poster-color-format-select"
            aria-label="Color format"
            value={format}
            onChange={(event) => onFormatChange(event.target.value as Format)}
          >
            {FORMATS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="poster-color-format-chevron"
            size={ICON_SIZE}
            aria-hidden="true"
          />
        </span>
        <span className="poster-color-box" data-format={format}>
          {format === "hex" && (
            <HexInput label="Hex" value={value} onChange={onChange} />
          )}
          {format === "rgb" &&
            RGB_LABELS.map((channel, index) => (
              <NumberInput
                key={channel}
                label={channel}
                max={255}
                value={rgb[index]}
                onChange={(amount) => {
                  const next = [...rgb] as Rgb;
                  next[index] = amount;
                  change(hexToHsv(rgbToHex(next), current.h));
                }}
              />
            ))}
          {format === "hsl" && (
            <>
              <NumberInput
                label="Hue"
                max={360}
                value={hsl.h}
                onChange={(h) => change(hslToHsv({ ...hsl, h }))}
              />
              <NumberInput
                label="Saturation"
                max={100}
                value={hsl.s}
                onChange={(s) => change(hslToHsv({ ...hsl, s }))}
              />
              <NumberInput
                label="Lightness"
                max={100}
                value={hsl.l}
                onChange={(l) => change(hslToHsv({ ...hsl, l }))}
              />
            </>
          )}
          {opacity !== undefined && onOpacityChange && (
            <PercentInput value={opacity} onChange={onOpacityChange} />
          )}
        </span>
      </div>

      <hr className="poster-color-rule" />

      <fieldset className="poster-color-swatches">
        <legend className="poster-studio-caption">{swatchesLabel}</legend>
        <div className="poster-color-swatch-grid">
          {swatches.map((swatch) => (
            <label key={swatch.id} className="poster-color-swatch">
              <input
                type="radio"
                name={name}
                className="poster-color-swatch-input"
                checked={colors?.[swatch.id] === value}
                onChange={() => {
                  if (colors) change(hexToHsv(colors[swatch.id], current.h));
                }}
              />
              <span
                className="poster-color-swatch-chip"
                style={{ background: `var(${token(swatch.id)})` }}
              />
              <span className="sr-only">{swatch.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

interface ColorFieldProps<Id extends string> {
  /** The field's caption, and the picker's name. */
  label: string;
  /** #rrggbb; null until the palette has been read. */
  value: string | null;
  onChange: (hex: string) => void;
  /** 0–1. With it, the field and picker show and set an opacity too. */
  opacity?: number;
  onOpacityChange?: (opacity: number) => void;
  /** The palette's swatches in the picker, under this caption. */
  swatchesLabel: string;
  swatches: readonly { id: Id; label: string }[];
  /** Each swatch's token. */
  token: (id: Id) => string;
  /** The swatch tokens as #rrggbb, once resolved. */
  colors: Record<Id, string> | null;
  onOpenChange?: (open: boolean) => void;
}

/**
 * A color as Figma's fill field shows it: a chip, the hex code and the
 * opacity, each editable in place. The chip opens the full picker.
 */
function ColorField<Id extends string>({
  label,
  value,
  onChange,
  opacity,
  onOpacityChange,
  onOpenChange,
  ...picker
}: ColorFieldProps<Id>) {
  const stacked = useStacked();
  // The format outlives the picker, as Figma's does.
  const [format, setFormat] = useState<Format>("hex");
  const disabled = value === null;

  return (
    <Popover.Root onOpenChange={onOpenChange}>
      <fieldset className="poster-color-fieldset">
        <legend className="poster-studio-caption">{label}</legend>
        <Popover.Anchor asChild>
          <div className="poster-color-field">
            <Popover.Trigger asChild>
              <button
                type="button"
                className="poster-color-chip"
                aria-label={`Open the ${label.toLowerCase()} picker`}
                disabled={disabled}
                data-sound="focus"
                style={
                  value
                    ? ({ "--chip-fill": chipFill(value, opacity) } as React.CSSProperties)
                    : undefined
                }
              />
            </Popover.Trigger>
            <HexInput label="Hex" value={value} onChange={onChange} disabled={disabled} />
            {opacity !== undefined && onOpacityChange && (
              <PercentInput value={opacity} onChange={onOpacityChange} disabled={disabled} />
            )}
          </div>
        </Popover.Anchor>
      </fieldset>
      <Popover.Portal>
        <Popover.Content
          className="poster-color-picker"
          aria-label={`${label} picker`}
          side={stacked ? "bottom" : "left"}
          align="start"
          sideOffset={stacked ? STACKED_OFFSET : SIDE_OFFSET}
          collisionPadding={COLLISION_PADDING}
        >
          {value && (
            <ColorPicker
              label={label}
              value={value}
              onChange={onChange}
              opacity={opacity}
              onOpacityChange={onOpacityChange}
              format={format}
              onFormatChange={setFormat}
              {...picker}
            />
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default ColorField;
