import { describe, expect, it } from "vitest";
import {
	contentBottom,
	distanceToSegment,
	InkPoint,
	isPenType,
	normalizePressure,
	penWidth,
	speedPressure,
	taperEnd,
	smoothInput,
	strokeHit,
	strokeOutline,
	strokesHitAlong,
	widthAtPressure,
} from "../src/geometry";

describe("smoothInput", () => {
	it("passes the first point through unchanged", () => {
		expect(smoothInput(null, { x: 3, y: 4, p: 0.7 })).toEqual({ x: 3, y: 4, p: 0.7 });
	});

	it("turns a whole-pixel staircase into a gradual slope", () => {
		// A mouse drawing a shallow line: y jumps by 1 every 5 px.
		const raw: InkPoint[] = [];
		for (let x = 0; x <= 60; x++) raw.push({ x, y: Math.floor(x / 5), p: 0.5 });
		let prev: InkPoint | null = null;
		const out: InkPoint[] = [];
		for (const pt of raw) out.push((prev = smoothInput(prev, pt)));
		let maxRawJump = 0;
		let maxSmoothJump = 0;
		for (let i = 1; i < raw.length; i++) {
			maxRawJump = Math.max(maxRawJump, Math.abs(raw[i].y - raw[i - 1].y));
			maxSmoothJump = Math.max(maxSmoothJump, Math.abs(out[i].y - out[i - 1].y));
		}
		expect(maxRawJump).toBe(1);
		expect(maxSmoothJump).toBeLessThan(0.6);
		// And it still follows the line overall.
		expect(out[out.length - 1].y).toBeGreaterThan(10);
	});

	it("does not move for streamline 0", () => {
		expect(smoothInput({ x: 0, y: 0, p: 0.5 }, { x: 10, y: 10, p: 0.5 }, 0)).toEqual({ x: 10, y: 10, p: 0.5 });
	});
});

describe("strokeOutline", () => {
	function pairs(flat: number[]): [number, number][] {
		const out: [number, number][] = [];
		for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
		return out;
	}

	it("returns nothing for an empty stroke and a circle for a dot", () => {
		expect(strokeOutline([], 2)).toEqual([]);
		const dot = pairs(strokeOutline([10, 10, 0.5], 4));
		expect(dot.length).toBeGreaterThan(8);
		for (const [x, y] of dot) expect(Math.hypot(x - 10, y - 10)).toBeCloseTo(2);
	});

	it("surrounds a straight line at half the width, with round caps", () => {
		const pts: number[] = [];
		for (let x = 0; x <= 100; x += 10) pts.push(x, 0, 0.5);
		const outline = pairs(strokeOutline(pts, 4)); // width 4 at pressure 0.5 -> radius 2
		const xs = outline.map((p) => p[0]);
		const ys = outline.map((p) => p[1]);
		expect(Math.min(...ys)).toBeCloseTo(-2);
		expect(Math.max(...ys)).toBeCloseTo(2);
		expect(Math.min(...xs)).toBeLessThan(0); // start cap reaches behind the first point
		expect(Math.max(...xs)).toBeGreaterThan(100); // end cap reaches past the last point
		for (const [x, y] of outline) expect(distanceToSegment(x, y, 0, 0, 100, 0)).toBeCloseTo(2, 5);
	});

	it("gets wider where the pen is pressed harder", () => {
		const outline = pairs(strokeOutline([0, 0, 0.1, 50, 0, 0.1, 100, 0, 1], 4));
		const near = (x: number) => Math.max(...outline.filter((p) => Math.abs(p[0] - x) < 1e-6).map((p) => p[1]));
		expect(near(100)).toBeGreaterThan(near(0));
	});

	it("ignores duplicate points", () => {
		expect(strokeOutline([5, 5, 0.5, 5, 5, 0.5], 2)).toEqual(strokeOutline([5, 5, 0.5], 2));
	});
});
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

describe("pressure for mouse and finger", () => {
	it("is heavier when slow and lighter when fast, changing gradually", () => {
		let slow = 0.5;
		let fast = 0.5;
		for (let i = 0; i < 30; i++) {
			slow = speedPressure(slow, 1, 16); // ~0.06 units/ms
			fast = speedPressure(fast, 40, 16); // ~2.5 units/ms
		}
		expect(slow).toBeGreaterThan(0.7);
		expect(fast).toBeLessThan(0.35);
		// One step never jumps all the way.
		expect(speedPressure(0.3, 1, 16)).toBeLessThan(0.5);
	});

	it("tapers only the end of a stroke", () => {
		const pts: number[] = [];
		for (let x = 0; x <= 100; x += 5) pts.push(x, 0, 0.6);
		const out = taperEnd(pts, 20);
		expect(out[2]).toBe(0.6); // start untouched
		expect(out[out.length - 1]).toBeCloseTo(0.6 * 0.15); // the very end is thin
		const p = (x: number) => out[(x / 5) * 3 + 2];
		expect(p(90)).toBeLessThan(p(80) + 1e-9);
		expect(p(70)).toBe(0.6); // before the taper
		expect(taperEnd([0, 0, 0.5], 10)).toEqual([0, 0, 0.5]);
	});
});

describe("pen types", () => {
	it("keeps the original pen unchanged", () => {
		expect(penWidth(undefined, 4, 0.7, 0)).toBe(widthAtPressure(4, 0.7));
		expect(penWidth("gel", 4, 0.7, 1)).toBe(widthAtPressure(4, 0.7));
	});

	it("makes the ballpoint nearly even and the brush very pressure-sensitive", () => {
		const range = (pen: "ballpoint" | "brush") => penWidth(pen, 4, 1, 0) / penWidth(pen, 4, 0.05, 0);
		expect(range("ballpoint")).toBeLessThan(1.4);
		expect(range("brush")).toBeGreaterThan(8);
	});

	it("gives the fountain pen thick and thin strokes by direction", () => {
		const along = penWidth("fountain", 4, 0.5, (3 * Math.PI) / 4); // moving along the nib
		const across = penWidth("fountain", 4, 0.5, Math.PI / 4); // moving across it
		expect(across).toBeGreaterThan(along * 2);
	});

	it("uses the pen in the stroke outline", () => {
		const pts = [0, 0, 0.5, 100, 0, 0.5];
		const ys = (pen?: "brush" | "ballpoint") =>
			Math.max(...strokeOutline(pts, 4, 8, pen).filter((_, i) => i % 2 === 1).map(Math.abs));
		expect(ys("ballpoint")).toBeCloseTo((4 * (0.85 + 0.15)) / 2);
		expect(ys()).toBeCloseTo(2);
	});

	it("recognizes valid pen names", () => {
		expect(isPenType("brush")).toBe(true);
		expect(isPenType("crayon")).toBe(false);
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

	it("hits text highlights by their rectangles", () => {
		const hl: Stroke = { id: "t", color: "#ff0", width: 0, points: [], createdAt: 0, rects: [10, 10, 100, 12, 10, 30, 50, 12] };
		expect(strokeHit(hl, 50, 15, 0)).toBe(true); // inside first line
		expect(strokeHit(hl, 55, 35, 0)).toBe(true); // inside second line
		expect(strokeHit(hl, 90, 35, 0)).toBe(false); // right of the shorter second line
		expect(strokeHit(hl, 90, 35, 40)).toBe(true); // reached with a big eraser
		expect(strokesHitAlong([hl], 0, 0, 200, 0, 2)).toEqual([]);
		expect(strokesHitAlong([hl], 50, 0, 50, 50, 2)).toEqual(["t"]);
		expect(contentBottom([hl])).toBe(42);
	});

	it("reports the lowest point of the content", () => {
		expect(contentBottom([])).toBe(0);
		expect(contentBottom([line, dot])).toBe(52);
	});
});
