import { useEffect, useState } from "react";
import { Palette, X } from "lucide-react";

/**
 * 141 — the party ballot color picker.  Beyond the original preset
 * swatches, the founding President can mix any color with hue,
 * saturation, and lightness sliders (or a raw hex entry).  The result is
 * stored as the same 6-digit hex that submit_candidacy_rpc, the
 * parties.color DB check, and the ballot's buildPartyColorTheme already
 * accept, and "Automatic" keeps its original meaning — an empty string,
 * which the ballot maps to its fixed palette.  A contrast hint warns when
 * the white text the ballot renders over the color would become hard to
 * read; any color remains selectable.
 */

/**
 * 141: preset ballot colors the founding President can quick-pick.  All
 * sit in the Tailwind 600-700 range — dark enough for white text and for
 * the ballot's derived tints to stay readable (maroon leads as the school
 * color).
 */
export const PARTY_COLOR_SWATCHES: { hex: string; label: string }[] = [
  { hex: "#5C0102", label: "Maroon" },
  { hex: "#B91C1C", label: "Red" },
  { hex: "#EA580C", label: "Orange" },
  { hex: "#D97706", label: "Amber" },
  { hex: "#4D7C0F", label: "Olive" },
  { hex: "#047857", label: "Green" },
  { hex: "#0E7490", label: "Cyan" },
  { hex: "#1D4ED8", label: "Blue" },
  { hex: "#6D28D9", label: "Violet" },
  { hex: "#DB2777", label: "Pink" },
];

/** HSL with h in 0-360 and s/l in 0-100.  Floats — hexToHsl/hslToHex are inverses. */
export interface Hsl {
  h: number;
  s: number;
  l: number;
}

function toHexChannel(channel: number): string {
  return Math.round(Math.min(255, Math.max(0, channel)))
    .toString(16)
    .padStart(2, "0");
}

/** HSL (h 0-360, s/l 0-100) → "#RRGGBB" — the format every consumer stores. */
export function hslToHex({ h, s, l }: Hsl): string {
  const sat = s / 100;
  const lig = l / 100;
  const chroma = (1 - Math.abs(2 * lig - 1)) * sat;
  const sector = (((h % 360) + 360) % 360) / 60;
  const secondary = chroma * (1 - Math.abs((sector % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (sector < 1) {
    r = chroma;
    g = secondary;
  } else if (sector < 2) {
    r = secondary;
    g = chroma;
  } else if (sector < 3) {
    g = chroma;
    b = secondary;
  } else if (sector < 4) {
    g = secondary;
    b = chroma;
  } else if (sector < 5) {
    r = secondary;
    b = chroma;
  } else {
    r = chroma;
    b = secondary;
  }
  const offset = lig - chroma / 2;
  return `#${toHexChannel((r + offset) * 255)}${toHexChannel((g + offset) * 255)}${toHexChannel(
    (b + offset) * 255,
  )}`.toUpperCase();
}

/** Parses "#RRGGBB" (or bare RRGGBB) into HSL, or null when malformed. */
export function hexToHsl(hex: string): Hsl | null {
  const match = /^#?([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

/** WCAG contrast ratio of the color against white (1..21). */
export function contrastAgainstWhite(hex: string): number {
  const match = /^#?([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!match) return 21;
  const value = parseInt(match[1], 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (luminance + 0.05);
}

/** Below this the ballot's white labels on the color get hard to read. */
const LOW_CONTRAST_THRESHOLD = 3;

/** Sliders open at the lead preset — the school maroon (#5C0102). */
const DEFAULT_HSL: Hsl = hexToHsl("#5C0102") ?? { h: 359, s: 98, l: 18 };

const HUE_TRACK =
  "linear-gradient(to right, #FF0000, #FFFF00, #00FF00, #00FFFF, #0000FF, #FF00FF, #FF0000)";

interface PaletteSliderProps {
  label: string;
  value: number;
  max: number;
  track: string;
  onInput: (value: number) => void;
}

function PaletteSlider({ label, value, max, track, onInput }: PaletteSliderProps) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-20 shrink-0 text-xs font-medium text-gray-600">{label}</span>
      <input
        type="range"
        min={0}
        max={max}
        step={1}
        value={Math.round(value)}
        aria-label={`${label} slider`}
        onChange={(event) => onInput(Number(event.target.value))}
        className="h-3 w-full cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-gray-300 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow [&::-moz-range-track]:h-full [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-transparent [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-gray-300 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-md"
        style={{ background: track }}
      />
      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-gray-500">
        {Math.round(value)}
      </span>
    </div>
  );
}

/** A color another party already wears — powers the duplicate warning. */
export interface PartyColorTaken {
  name: string;
  color: string;
}

/** The first party already wearing `hex` (case-insensitive), if any. */
function findDuplicateColor(hex: string, taken: PartyColorTaken[]): PartyColorTaken | null {
  if (!/^#[0-9A-F]{6}$/.test(hex)) return null;
  return taken.find((entry) => entry.color.trim().toUpperCase() === hex) ?? null;
}

/** Shared amber warning line for a color another slate already wears. */
function DuplicateColorWarning({ partyName }: { partyName: string }) {
  return (
    <p className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
      {partyName} already wears this color — pick a different one so voters can tell the slates
      apart.
    </p>
  );
}

interface PartyColorPickerProps {
  /** "" keeps the ballot's automatic palette color; otherwise "#RRGGBB". */
  value: string;
  onChange: (hex: string) => void;
  /** Colors other parties already wear — powers the duplicate warning. */
  takenColors?: PartyColorTaken[];
}

export function PartyColorPicker({ value, onChange, takenColors = [] }: PartyColorPickerProps) {
  const [hsl, setHsl] = useState<Hsl>(() =>
    value ? hexToHsl(value) ?? DEFAULT_HSL : DEFAULT_HSL,
  );
  const [hexDraft, setHexDraft] = useState(value);

  // An externally-set value (preset click, saved revision color) re-positions
  // the sliders; slider-driven changes already match and are left alone.
  // "Automatic" (empty string) keeps the sliders where the founder left them.
  useEffect(() => {
    if (!value) return;
    const next = hexToHsl(value);
    if (!next) return;
    setHsl((prev) =>
      prev.h === next.h && prev.s === next.s && prev.l === next.l ? prev : next,
    );
  }, [value]);

  useEffect(() => {
    setHexDraft(value);
  }, [value]);

  const activeHex = value.trim().toUpperCase();
  const hasColor = /^#[0-9A-F]{6}$/.test(activeHex);
  const lowContrast = hasColor && contrastAgainstWhite(activeHex) < LOW_CONTRAST_THRESHOLD;
  const duplicate = findDuplicateColor(activeHex, takenColors);

  const commitHsl = (next: Hsl) => {
    setHsl(next);
    onChange(hslToHex(next));
  };

  const commitHexDraft = () => {
    const body = hexDraft.trim().replace(/^#/, "");
    const expanded = /^[0-9a-fA-F]{3}$/.test(body)
      ? body.split("").map((ch) => ch + ch).join("")
      : body;
    if (/^[0-9a-fA-F]{6}$/.test(expanded)) {
      onChange(`#${expanded.toUpperCase()}`);
      setHexDraft(`#${expanded.toUpperCase()}`);
    } else {
      setHexDraft(value);
    }
  };

  return (
    <div>
      {/* Live preview — the "Aa" pair is exactly the readability trade the
          ballot makes (white labels over the color); the hex caption flips
          to dark on pale colors where white would wash out. */}
      <div className="flex items-center gap-2">
        {hasColor ? (
          <div
            className="relative h-16 flex-1 overflow-hidden rounded-xl border border-gray-200"
            style={{ backgroundColor: activeHex }}
          >
            <span
              className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-bold"
              style={{ color: "#FFFFFF" }}
            >
              Aa
            </span>
            <span
              className="absolute right-4 top-1/2 -translate-y-1/2 text-2xl font-bold"
              style={{ color: "#111827" }}
            >
              Aa
            </span>
            <span
              className="absolute bottom-1 left-1/2 -translate-x-1/2 text-[11px] font-semibold tabular-nums tracking-wide"
              style={{ color: lowContrast ? "#111827" : "#FFFFFF" }}
            >
              {activeHex}
            </span>
          </div>
        ) : (
          <div className="flex h-16 flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed border-gray-300 bg-gray-50">
            <span className="text-sm font-medium text-gray-500">Automatic</span>
            <span className="text-[11px] text-gray-400">the ballot assigns a color no other party wears</span>
          </div>
        )}
        <button
          type="button"
          aria-pressed={!value}
          onClick={() => onChange("")}
          className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
            !value
              ? "bg-gray-900 text-white border-gray-900"
              : "bg-white text-gray-600 border-gray-300 hover:border-gray-500"
          }`}
        >
          Automatic
        </button>
      </div>

      {duplicate && <DuplicateColorWarning partyName={duplicate.name} />}
      {lowContrast && (
        <p className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
          White text may be hard to read on this color — the ballot labels sit on white. Try
          dragging Lightness down a little.
        </p>
      )}

      {/* Preset quick-picks — the original swatch row, kept as shortcuts. */}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {PARTY_COLOR_SWATCHES.map((swatch) => {
          const selected = activeHex === swatch.hex.toUpperCase();
          return (
            <button
              key={swatch.hex}
              type="button"
              title={swatch.label}
              aria-pressed={selected}
              aria-label={`${swatch.label} party color`}
              onClick={() => onChange(swatch.hex)}
              className={`w-7 h-7 rounded-full border-2 transition-all duration-150 ${
                selected
                  ? "border-gray-900 scale-110 shadow-md"
                  : "border-white shadow-sm hover:scale-110 hover:shadow-md"
              }`}
              style={{ backgroundColor: swatch.hex }}
            />
          );
        })}
      </div>

      <div className="mt-3 space-y-2.5">
        <PaletteSlider
          label="Hue"
          value={hsl.h}
          max={360}
          track={HUE_TRACK}
          onInput={(h) => commitHsl({ ...hsl, h })}
        />
        <PaletteSlider
          label="Saturation"
          value={hsl.s}
          max={100}
          track={`linear-gradient(to right, hsl(${hsl.h.toFixed(2)} 0% ${hsl.l.toFixed(2)}%), hsl(${hsl.h.toFixed(2)} 100% ${hsl.l.toFixed(2)}%))`}
          onInput={(s) => commitHsl({ ...hsl, s })}
        />
        <PaletteSlider
          label="Lightness"
          value={hsl.l}
          max={100}
          track={`linear-gradient(to right, #000000, hsl(${hsl.h.toFixed(2)} ${hsl.s.toFixed(2)}% 50%), #FFFFFF)`}
          onInput={(l) => commitHsl({ ...hsl, l })}
        />
      </div>

      <div className="mt-2.5 flex items-center gap-3">
        <span className="w-20 shrink-0 text-xs font-medium text-gray-600">Hex</span>
        <input
          type="text"
          value={hexDraft}
          maxLength={7}
          placeholder="#5C0102"
          aria-label="Party color hex code"
          onChange={(event) => {
            setHexDraft(event.target.value);
            const body = event.target.value.trim().replace(/^#/, "");
            if (/^[0-9a-fA-F]{6}$/.test(body)) {
              onChange(`#${body.toUpperCase()}`);
            }
          }}
          onBlur={commitHexDraft}
          className="w-28 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm tabular-nums focus:border-[#5C0102] focus:outline-none focus:ring-2 focus:ring-red-100"
        />
      </div>
    </div>
  );
}

interface PartyColorFieldProps {
  /** "" keeps the ballot's automatic palette color; otherwise "#RRGGBB". */
  value: string;
  onChange: (hex: string) => void;
  /** Colors other parties already wear — powers the duplicate warning. */
  takenColors?: PartyColorTaken[];
}

/**
 * 141b — the form-facing wrapper: a compact trigger (color chip + state)
 * between New Party Name and Elective Position, with the full palette
 * picker inside a modal.  Edits apply live while the modal is open, so
 * Done/Escape/backdrop only dismiss it.  The duplicate warning shows both
 * here — visible without opening the modal — and inside, next to the
 * preview, where the founder is actually choosing.
 */
export function PartyColorField({ value, onChange, takenColors = [] }: PartyColorFieldProps) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const activeHex = value.trim().toUpperCase();
  const hasColor = /^#[0-9A-F]{6}$/.test(activeHex);
  const duplicate = findDuplicateColor(activeHex, takenColors);

  return (
    <div>
      <label className="block text-sm text-gray-700 mt-4 mb-1.5">Party Color</label>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm transition-colors hover:border-gray-400 focus:outline-none focus:ring-2 focus:ring-red-100"
      >
        <span
          aria-hidden="true"
          className="h-6 w-6 shrink-0 rounded-full border border-gray-300"
          style={
            hasColor
              ? { backgroundColor: activeHex }
              : {
                  background:
                    "linear-gradient(135deg, #5C0102, #1D4ED8, #047857, #6D28D9, #D97706)",
                }
          }
        />
        <span className="font-medium tabular-nums text-gray-700">
          {hasColor ? activeHex : "Automatic"}
        </span>
        <span className="ml-auto flex items-center gap-1 text-xs text-gray-400">
          <Palette size={14} />
          Choose
        </span>
      </button>
      {duplicate && <DuplicateColorWarning partyName={duplicate.name} />}
      <p className="text-xs text-gray-400 mt-1">
        Optional — the color your party wears on the public ballot. Leave on Automatic and the
        ballot assigns one no other party wears.
      </p>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/50"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Party Color"
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-800">Party Color</h3>
              <button
                type="button"
                aria-label="Close party color picker"
                onClick={() => setOpen(false)}
                className="rounded-full p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600"
              >
                <X size={18} />
              </button>
            </div>
            <PartyColorPicker value={value} onChange={onChange} takenColors={takenColors} />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="mt-4 w-full rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
