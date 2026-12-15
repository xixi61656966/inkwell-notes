import { describe, expect, it } from "vitest";
import { DEFAULT_PALETTE, isHexColor, MAX_PALETTE, nextColorToAdd, sanitizePalette } from "../src/palette";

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

	it("suggests an unused default color to add", () => {
		expect(nextColorToAdd([DEFAULT_PALETTE[0]])).toBe(DEFAULT_PALETTE[1]);
		expect(nextColorToAdd(DEFAULT_PALETTE)).toBe("#000000");
	});
});
