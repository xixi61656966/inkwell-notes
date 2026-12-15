import { describe, expect, it } from "vitest";
import { clampZoom, currentPageIndex, fitScale, MAX_ZOOM, MIN_ZOOM, stepZoom } from "../src/pdfLayout";

describe("zoom", () => {
	it("clamps", () => {
		expect(clampZoom(0.1)).toBe(MIN_ZOOM);
		expect(clampZoom(10)).toBe(MAX_ZOOM);
		expect(clampZoom(Number.NaN)).toBe(1);
		expect(clampZoom(1.7)).toBe(1.7);
	});

	it("steps through presets from any value", () => {
		expect(stepZoom(1, 1)).toBe(1.25);
		expect(stepZoom(1, -1)).toBe(0.8);
		expect(stepZoom(1.1, 1)).toBe(1.25);
		expect(stepZoom(1.1, -1)).toBe(1);
		expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
		expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
	});

	it("fits the widest page to the available width", () => {
		expect(fitScale(800, 612)).toBeCloseTo(800 / 612);
		expect(fitScale(0, 612)).toBe(1);
		expect(fitScale(800, 0)).toBe(1);
	});
});

describe("currentPageIndex", () => {
	const tops = [0, 1100, 2200];
	const heights = [1000, 1000, 1000];

	it("picks the page under the viewport center", () => {
		expect(currentPageIndex(tops, heights, 500)).toBe(0);
		expect(currentPageIndex(tops, heights, 1500)).toBe(1);
		expect(currentPageIndex(tops, heights, 3000)).toBe(2);
	});

	it("picks the nearest page when the center falls in a gap or outside", () => {
		expect(currentPageIndex(tops, heights, 1050)).toBe(0);
		expect(currentPageIndex(tops, heights, 1090)).toBe(1);
		expect(currentPageIndex(tops, heights, 99999)).toBe(2);
		expect(currentPageIndex([], [], 10)).toBe(0);
	});
});
