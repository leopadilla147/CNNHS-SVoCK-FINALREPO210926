import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  PARTY_COLOR_SWATCHES,
  PartyColorField,
  PartyColorPicker,
  contrastAgainstWhite,
  hexToHsl,
  hslToHex,
} from "./PartyColorPicker";

describe("hex ↔ HSL helpers", () => {
  it("round-trips every preset swatch", () => {
    for (const swatch of PARTY_COLOR_SWATCHES) {
      const hsl = hexToHsl(swatch.hex);
      expect(hsl).not.toBeNull();
      expect(hslToHex(hsl!)).toBe(swatch.hex);
    }
  });

  it("converts primary and neutral anchors exactly", () => {
    expect(hslToHex({ h: 0, s: 100, l: 50 })).toBe("#FF0000");
    expect(hslToHex({ h: 120, s: 100, l: 50 })).toBe("#00FF00");
    expect(hslToHex({ h: 240, s: 100, l: 50 })).toBe("#0000FF");
    expect(hslToHex({ h: 0, s: 0, l: 50 })).toBe("#808080");
    expect(hslToHex({ h: 0, s: 0, l: 0 })).toBe("#000000");
    expect(hslToHex({ h: 0, s: 0, l: 100 })).toBe("#FFFFFF");
  });

  it("rejects malformed hex", () => {
    expect(hexToHsl("#5C01")).toBeNull();
    expect(hexToHsl("#ZZZZZZ")).toBeNull();
    expect(hexToHsl("")).toBeNull();
  });
});

describe("contrastAgainstWhite", () => {
  it("scores the extremes", () => {
    expect(contrastAgainstWhite("#FFFFFF")).toBeCloseTo(1, 5);
    expect(contrastAgainstWhite("#000000")).toBeCloseTo(21, 0);
  });

  it("flags pale colors but passes ballot-range colors", () => {
    expect(contrastAgainstWhite("#FFFF00")).toBeLessThan(3);
    expect(contrastAgainstWhite("#1D4ED8")).toBeGreaterThan(3);
    expect(contrastAgainstWhite("#5C0102")).toBeGreaterThan(7);
  });
});

describe("PartyColorPicker", () => {
  it("shows the automatic state and exits it via a preset", () => {
    const onChange = vi.fn();
    render(<PartyColorPicker value="" onChange={onChange} />);
    expect(screen.getByText("the ballot assigns a color no other party wears")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Blue party color" }));
    expect(onChange).toHaveBeenCalledWith("#1D4ED8");
  });

  it("previews the active color and returns to automatic", () => {
    const onChange = vi.fn();
    render(<PartyColorPicker value="#1D4ED8" onChange={onChange} />);
    expect(screen.getByText("#1D4ED8")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Automatic" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("warns when white text would be hard to read", () => {
    render(<PartyColorPicker value="#FFFF00" onChange={vi.fn()} />);
    expect(screen.getByText(/White text may be hard to read/i)).toBeTruthy();
  });

  it("mixes a color from the hue slider", () => {
    const onChange = vi.fn();
    render(<PartyColorPicker value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Hue slider"), { target: { value: "180" } });
    expect(onChange).toHaveBeenCalledWith(expect.stringMatching(/^#[0-9A-F]{6}$/));
  });

  it("warns next to the preview when the color is taken", () => {
    render(
      <PartyColorPicker
        value="#5C0102"
        onChange={vi.fn()}
        takenColors={[{ name: "Maroon Party", color: "#5C0102" }]}
      />,
    );
    expect(screen.getByText(/Maroon Party already wears this color/i)).toBeTruthy();
  });
});

describe("PartyColorField", () => {
  const baseTaken = [{ name: "Team Blue", color: "#1d4ed8" }];

  it("opens the picker in a modal from the trigger and closes it on Done", () => {
    render(<PartyColorField value="" onChange={vi.fn()} />);
    // Modal closed — the sliders are not in the document.
    expect(screen.queryByLabelText("Hue slider")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /choose/i }));
    expect(screen.getByRole("dialog", { name: "Party Color" })).toBeTruthy();
    expect(screen.getByLabelText("Hue slider")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Hue slider")).toBeNull();
  });

  it("closes the modal on Escape and on backdrop click", () => {
    render(<PartyColorField value="" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /choose/i }));
    expect(screen.getByLabelText("Hue slider")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("Hue slider")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /choose/i }));
    fireEvent.click(screen.getByRole("dialog", { name: "Party Color" }).parentElement!);
    expect(screen.queryByLabelText("Hue slider")).toBeNull();
  });

  it("warns when the picked color matches another party's", () => {
    const onChange = vi.fn();
    render(<PartyColorField value="#1D4ED8" onChange={onChange} takenColors={baseTaken} />);
    // Visible from the form without opening the modal (case-insensitive match).
    expect(screen.getByText(/Team Blue already wears this color/i)).toBeTruthy();
    // And again inside the modal, next to the preview.
    fireEvent.click(screen.getByRole("button", { name: /choose/i }));
    expect(screen.getAllByText(/Team Blue already wears this color/i).length).toBe(2);
  });

  it("does not warn for a color no other party wears", () => {
    render(
      <PartyColorField
        value="#1D4ED8"
        onChange={vi.fn()}
        takenColors={[{ name: "Team Red", color: "#5C0102" }]}
      />,
    );
    expect(screen.queryByText(/already wears this color/i)).toBeNull();
  });

  it("commits picks made inside the modal live", () => {
    const onChange = vi.fn();
    render(<PartyColorField value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /choose/i }));
    fireEvent.click(screen.getByRole("button", { name: "Blue party color" }));
    expect(onChange).toHaveBeenCalledWith("#1D4ED8");
  });
});
