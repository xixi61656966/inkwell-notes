import { describe, expect, it } from "vitest";
import { DEFAULT_MARK_COLOR, MARK_COLORS, markFillOpacity } from "../src/marks";
import {
	addPaletteColor,
	removePaletteColor,
	DEFAULT_PALETTE,
	isHexColor,
	MAX_PALETTE,
	migrateColor,
	migratePalette,
	nextColorToAdd,
	sanitizePalette,
} from "../src/palette";
import { DEFAULT_HIGHLIGHTER_COLOR, highlighterAlpha } from "../src/tools";

describe("palette", () => {
	it("accepts only #rrggbb colors", () => {
		expect(isHexColor("#12abEF")).toBe(true);
		expect(isHexColor("#123")).toBe(false);
		expect(isHexColor("red")).toBe(false);
		expect(isHexColor("auto")).toBe(false);
		expect(isHexColor(5)).toBe(false);
	});

	it("falls back to the default palette for missing or empty data", () => {
		expect(sanitizePalette(undefined)).toEqual(DEFAULT_PALETTE);
		expect(sanitizePalette([])).toEqual(DEFAULT_PALETTE);
		expect(sanitizePalette(["nope"])).toEqual(DEFAULT_PALETTE);
	});

	it("drops invalid entries and duplicates, and lower-cases", () => {
		expect(sanitizePalette(["#AA0000", "x", "#aa0000", "#00ff00"])).toEqual(["#aa0000", "#00ff00"]);
	});

	it("caps the number of colors", () => {
		const many = Array.from({ length: 40 }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`);
		expect(sanitizePalette(many)).toHaveLength(MAX_PALETTE);
	});

	it("default colors are valid and distinct", () => {
		expect(DEFAULT_PALETTE.every(isHexColor)).toBe(true);
		expect(new Set(DEFAULT_PALETTE).size).toBe(DEFAULT_PALETTE.length);
	});

	it("moves both older default palettes to the new one and keeps custom ones", () => {
		const first = ["#e03e3e", "#f08c2e", "#d4a017", "#2f9e5b", "#14a3a3", "#2f6fe4", "#7d4fd6", "#e0559b", "#9a6b4f", "#868e96"];
		const muted = ["#b4533f", "#c27c3e", "#b08d3c", "#5e8061", "#3e7c80", "#4a6c9b", "#7a669e", "#b0657a", "#8a6d55", "#6e7681"];
		for (const old of [first, muted]) {
			expect(migratePalette(old)).toEqual(DEFAULT_PALETTE);
			expect(migratePalette(old.map((c) => c.toUpperCase()))).toEqual(DEFAULT_PALETTE);
			old.forEach((c, i) => expect(migrateColor(c)).toBe(DEFAULT_PALETTE[i]));
		}
		const custom = [...first.slice(0, 9), "#123456"];
		expect(migratePalette(custom)).toEqual(custom);
		expect(migrateColor("#123456")).toBe("#123456");
	});

	it("keeps the four annotation colors and builds the palette around them", () => {
		expect(MARK_COLORS).toEqual(["#ffb300", "#1a5cff", "#ff2e7e", "#e50914"]);
		expect(DEFAULT_MARK_COLOR).toBe("#ffb300");
		for (const c of MARK_COLORS) expect(DEFAULT_PALETTE).toContain(c);
		// The muted defaults of the previous version return to them.
		expect(["#e2b04a", "#6f9bd1", "#d6849c", "#c8644f"].map(migrateColor)).toEqual(MARK_COLORS);
		expect(migrateColor("#ffd43b")).toBe(DEFAULT_HIGHLIGHTER_COLOR);
		expect(migrateColor("#ecc25a")).toBe(DEFAULT_HIGHLIGHTER_COLOR);
		expect(migrateColor("#ffb300")).toBe("#ffb300");
	});

	it("highlights use the full color over a PDF page and stay light elsewhere", () => {
		expect(markFillOpacity("highlight", true)).toBe(1);
		expect(markFillOpacity("comment", true)).toBe(0.22);
		expect(markFillOpacity("underline", true)).toBe(1);
		expect(markFillOpacity("highlight", false)).toBeLessThan(0.5);
		expect(highlighterAlpha(0.35, true)).toBeGreaterThan(0.75);
		expect(highlighterAlpha(0.35, false)).toBeCloseTo(0.5075);
		expect(highlighterAlpha(0.9, true)).toBe(1);
	});

	it("pen colors stay visible on white and on a dark theme", () => {
		const lum = (hex: string) => {
			const [r, g, b] = [1, 3, 5].map((i) => {
				const v = parseInt(hex.slice(i, i + 2), 16) / 255;
				return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		for (const c of DEFAULT_PALETTE) {
			const l = lum(c);
			// Bright colors like amber are lighter on white; they must still show.
			expect(1.05 / (l + 0.05)).toBeGreaterThan(1.7); // on white
			expect((l + 0.05) / (lum("#1e1e1e") + 0.05)).toBeGreaterThan(2.5); // on Obsidian's dark background
		}
	});

	it("adds and removes colors", () => {
		expect(addPaletteColor(["#111111"], "#ABCDEF")).toEqual(["#111111", "#abcdef"]);
		expect(addPaletteColor(["#111111"], "#111111")).toEqual(["#111111"]);
		expect(addPaletteColor(["#111111"], "nope")).toEqual(["#111111"]);
		const full = Array.from({ length: MAX_PALETTE }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`);
		expect(addPaletteColor(full, "#ffffff")).toHaveLength(MAX_PALETTE);
		expect(removePaletteColor(["#111111", "#222222"], "#222222")).toEqual(["#111111"]);
		expect(removePaletteColor(["#111111"], "#111111")).toEqual(["#111111"]);
		expect(sanitizePalette(undefined, MARK_COLORS)).toEqual(MARK_COLORS);
	});

	it("suggests an unused default color to add", () => {
		expect(nextColorToAdd([DEFAULT_PALETTE[0]])).toBe(DEFAULT_PALETTE[1]);
		expect(nextColorToAdd(DEFAULT_PALETTE)).toBe("#000000");
	});
});
