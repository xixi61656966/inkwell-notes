import { describe, expect, it } from "vitest";
import {
	contentBottom,
	distanceToSegment,
	normalizePressure,
	strokeHit,
	strokesHitAlong,
	widthAtPressure,
} from "../src/geometry";
import type { Stroke } from "../src/model";

const line: Stroke = { id: "h", color: "auto", width: 2, points: [0, 0, 0.5, 100, 0, 0.5], createdAt: 0 };
const dot: Stroke = { id: "d", color: "auto", width: 2, points: [50, 50, 0.5], createdAt: 0 };

describe("pressure", () => {
	it("maps pressure 0.5 to the base width and grows with pressure", () => {
		expect(widthAtPressure(4, 0.5)).toBeCloseTo(4);
		expect(widthAtPressure(4, 1)).toBeGreaterThan(widthAtPressure(4, 0.5));
		expect(widthAtPressure(4, 0)).toBeGreaterThan(0);
	});

	it("clamps out-of-range pressure", () => {
		expect(widthAtPressure(4, 5)).toBe(widthAtPressure(4, 1));
		expect(widthAtPressure(4, -1)).toBe(widthAtPressure(4, 0));
	});

	it("uses a constant pressure for mouse and touch", () => {
		expect(normalizePressure("mouse", 0)).toBe(0.5);
		expect(normalizePressure("touch", 1)).toBe(0.5);
	});

	it("keeps pen pressure but never zero", () => {
		expect(normalizePressure("pen", 0.8)).toBe(0.8);
		expect(normalizePressure("pen", 0)).toBeGreaterThan(0);
		expect(normalizePressure("pen", Number.NaN)).toBeGreaterThan(0);
	});
});

describe("hit testing", () => {
	it("measures distance to a segment, including its ends", () => {
		expect(distanceToSegment(50, 10, 0, 0, 100, 0)).toBeCloseTo(10);
		expect(distanceToSegment(-3, 4, 0, 0, 100, 0)).toBeCloseTo(5);
		expect(distanceToSegment(3, 4, 0, 0, 0, 0)).toBeCloseTo(5);
	});

	it("hits a line within the radius and misses beyond it", () => {
		expect(strokeHit(line, 50, 5, 5)).toBe(true);
		expect(strokeHit(line, 50, 20, 5)).toBe(false);
		expect(strokeHit(line, 300, 0, 5)).toBe(false);
	});

	it("hits single-point strokes", () => {
		expect(strokeHit(dot, 53, 50, 3)).toBe(true);
		expect(strokeHit(dot, 70, 50, 3)).toBe(false);
	});

	it("finds strokes crossed by a fast eraser movement", () => {
		// Eraser jumps from above the line to below it in one event.
		expect(strokesHitAlong([line, dot], 50, -40, 50, 40, 3)).toEqual(["h"]);
		expect(strokesHitAlong([line, dot], 200, 200, 210, 210, 3)).toEqual([]);
	});

	it("reports the lowest point of the content", () => {
		expect(contentBottom([])).toBe(0);
		expect(contentBottom([line, dot])).toBe(52);
	});
});
