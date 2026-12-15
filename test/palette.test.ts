import { describe, expect, it } from "vitest";
import { DEFAULT_MARK_COLOR, MARK_COLORS } from "../src/marks";
import {
	DEFAULT_PALETTE,
	isHexColor,
	MAX_PALETTE,
	migrateColor,
	migratePalette,
	nextColorToAdd,
	sanitizePalette,
} from "../src/palette";
import { DEFAULT_HIGHLIGHTER_COLOR } from "../src/tools";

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

	it("moves old default colors to the new palette and keeps custom ones", () => {
		const old = ["#e03e3e", "#f08c2e", "#d4a017", "#2f9e5b", "#14a3a3", "#2f6fe4", "#7d4fd6", "#e0559b", "#9a6b4f", "#868e96"];
		expect(migratePalette(old)).toEqual(DEFAULT_PALETTE);
		expect(migratePalette(old.map((c) => c.toUpperCase()))).toEqual(DEFAULT_PALETTE);
		const custom = [...old.slice(0, 9), "#123456"];
		expect(migratePalette(custom)).toEqual(custom);
		old.forEach((c, i) => expect(migrateColor(c)).toBe(DEFAULT_PALETTE[i]));
		expect(migrateColor("#123456")).toBe("#123456");
	});

	it("moves old highlighter and mark defaults to the new ones", () => {
		expect(migrateColor("#ffd43b")).toBe(DEFAULT_HIGHLIGHTER_COLOR);
		expect(["#ffb300", "#1a5cff", "#ff2e7e", "#e50914"].map(migrateColor)).toEqual(MARK_COLORS.slice(0, 4));
		expect(MARK_COLORS.every(isHexColor)).toBe(true);
		expect(DEFAULT_MARK_COLOR).toBe(MARK_COLORS[0]);
	});

	it("new pen colors are readable on white and on a dark theme", () => {
		const lum = (hex: string) => {
			const [r, g, b] = [1, 3, 5].map((i) => {
				const v = parseInt(hex.slice(i, i + 2), 16) / 255;
				return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		for (const c of DEFAULT_PALETTE) {
			const l = lum(c);
			expect(1.05 / (l + 0.05)).toBeGreaterThan(3); // on white
			expect((l + 0.05) / (lum("#1e1e1e") + 0.05)).toBeGreaterThan(2.9); // on Obsidian's dark background
		}
	});

	it("suggests an unused default color to add", () => {
		expect(nextColorToAdd([DEFAULT_PALETTE[0]])).toBe(DEFAULT_PALETTE[1]);
		expect(nextColorToAdd(DEFAULT_PALETTE)).toBe("#000000");
	});
});
