import { describe, expect, it } from "vitest";
import { nearestPreset, previewThickness, WIDTH_PRESETS } from "../src/tools";

describe("tools", () => {
	it("presets are sorted thinnest first and the highlighter is wider than the pen", () => {
		for (const presets of Object.values(WIDTH_PRESETS)) {
			expect([...presets].sort((a, b) => a - b)).toEqual(presets);
		}
		expect(WIDTH_PRESETS.highlighter[0]).toBeGreaterThan(WIDTH_PRESETS.pen[WIDTH_PRESETS.pen.length - 1]);
	});

	it("finds the nearest preset for any width", () => {
		expect(nearestPreset("pen", 1)).toBe(0);
		expect(nearestPreset("pen", 3)).toBe(1);
		expect(nearestPreset("pen", 100)).toBe(WIDTH_PRESETS.pen.length - 1);
		expect(nearestPreset("highlighter", 16)).toBe(1);
	});

	it("keeps previews visible but bounded", () => {
		expect(previewThickness(1, 0.1)).toBe(1.5);
		expect(previewThickness(44, 1)).toBe(12);
		expect(previewThickness(4, 1)).toBe(4);
	});
});
