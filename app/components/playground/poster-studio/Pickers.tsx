"use client";

import React, { useId } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { BLEND_GROUPS, blendLabel, type BlendMode } from "./blend";
import { BRUSHES, brushById, type BrushId } from "./brushes";

// The menu sits this far below its trigger and keeps this far from the
// viewport's edges.
const MENU_OFFSET = 8;
const MENU_COLLISION_PADDING = 16;
const ICON_SIZE = 16;

/** Each brush's sample stroke as a mask (see PosterRenderer.previewMask). */
export type BrushPreviews = Partial<Record<BrushId, string>>;

/**
 * A brush's sample stroke, painted in the surrounding text color through
 * its mask, so it follows the theme and the highlighted row. Empty until
 * the renderer has drawn the masks.
 */
function BrushStroke({ mask }: { mask?: string }) {
  return (
    <span
      className="poster-brush-stroke"
      aria-hidden="true"
      data-ready={mask ? "" : undefined}
      style={
        mask
          ? { maskImage: `url(${mask})`, WebkitMaskImage: `url(${mask})` }
          : undefined
      }
    />
  );
}

interface PickerProps {
  /** The visible label; with the value, it names the trigger. */
  label: string;
  value: string;
  /** Shown in the trigger beside the value. */
  preview?: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * A labelled trigger that opens a menu of choices: Radix's dropdown menu,
 * so the keyboard, typeahead, focus and dismissal follow the menu pattern.
 * Not modal: the page keeps scrolling and nothing behind it goes inert.
 */
function Picker({ label, value, preview, onOpenChange, children }: PickerProps) {
  const id = useId();
  return (
    <Menu.Root modal={false} onOpenChange={onOpenChange}>
      <div className="poster-studio-field">
        <span className="poster-studio-caption" id={`${id}-label`}>
          {label}
        </span>
        <Menu.Trigger asChild>
          <button
            type="button"
            className="poster-picker-trigger"
            aria-labelledby={`${id}-label ${id}-value`}
            data-sound="focus"
          >
            <span className="poster-picker-value" id={`${id}-value`}>
              {value}
            </span>
            {preview}
            <ChevronDown
              className="poster-picker-chevron"
              size={ICON_SIZE}
              aria-hidden="true"
            />
          </button>
        </Menu.Trigger>
      </div>
      <Menu.Portal>
        <Menu.Content
          className="poster-picker-menu"
          align="start"
          sideOffset={MENU_OFFSET}
          collisionPadding={MENU_COLLISION_PADDING}
          loop
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Indicator() {
  return (
    <Menu.ItemIndicator className="poster-picker-check">
      <Check size={ICON_SIZE} aria-hidden="true" />
    </Menu.ItemIndicator>
  );
}

/** The brush library, each brush with its sample stroke. */
export function BrushPicker({
  value,
  onChange,
  previews,
}: {
  value: BrushId;
  onChange: (brush: BrushId) => void;
  previews: BrushPreviews;
}) {
  return (
    <Picker
      label="Brush"
      value={brushById(value).name}
      preview={<BrushStroke mask={previews[value]} />}
    >
      <Menu.RadioGroup
        value={value}
        onValueChange={(brush) => onChange(brush as BrushId)}
      >
        {BRUSHES.map((brush) => (
          <Menu.RadioItem
            key={brush.id}
            value={brush.id}
            className="poster-picker-item poster-picker-brush"
            data-sound="tick"
            data-haptic="selection"
          >
            <Indicator />
            <span className="poster-picker-item-label">{brush.name}</span>
            <BrushStroke mask={previews[brush.id]} />
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Picker>
  );
}

/**
 * The sixteen blend modes in their families. With a stroke selected,
 * moving through the list previews each mode on it (`onPreview`); closing
 * the menu ends the preview.
 */
export function BlendPicker({
  value,
  onChange,
  onPreview,
}: {
  value: BlendMode;
  onChange: (mode: BlendMode) => void;
  onPreview?: (mode: BlendMode | null) => void;
}) {
  return (
    <Picker
      label="Blend"
      value={blendLabel(value)}
      onOpenChange={(open) => {
        if (!open) onPreview?.(null);
      }}
    >
      <Menu.RadioGroup
        value={value}
        onValueChange={(mode) => onChange(mode as BlendMode)}
      >
        {BLEND_GROUPS.map((group) => (
          <Menu.Group key={group.label}>
            {/* A family of one needs no heading: Normal names itself. */}
            {group.modes.length > 1 && (
              <Menu.Label asChild>
                <span className="poster-picker-heading">{group.label}</span>
              </Menu.Label>
            )}
            {group.modes.map((mode) => (
              <Menu.RadioItem
                key={mode.id}
                value={mode.id}
                className="poster-picker-item"
                data-sound="tick"
                data-haptic="selection"
                onFocus={() => onPreview?.(mode.id)}
              >
                <Indicator />
                <span className="poster-picker-item-label">{mode.label}</span>
              </Menu.RadioItem>
            ))}
          </Menu.Group>
        ))}
      </Menu.RadioGroup>
    </Picker>
  );
}
