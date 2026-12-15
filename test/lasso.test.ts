import { describe, expect, it } from "vitest";
import {
	cloneStrokes,
	cornerScale,
	inkClipboard,
	pointInPolygon,
	selectionBounds,
	setInkClipboard,
	strokesInLasso,
	transformStroke,
} from "../src/lasso";
import { Stroke } from "../src/model";

const square = [0, 0, 100, 0, 100, 100, 0, 100];

function line(id: string, x0: number, y0: number, x1: number, y1: number): Stroke {
	return { id, color: "auto", width: 2, points: [x0, y0, 0.5, (x0 + x1) / 2, (y0 + y1) / 2, 0.5, x1, y1, 0.5], createdAt: 1 };
}

describe("pointInPolygon", () => {
	it("tells inside from outside, also for concave shapes", () => {
		expect(pointInPolygon(50, 50, square)).toBe(true);
		expect(pointInPolygon(150, 50, square)).toBe(false);
		const u = [0, 0, 30, 0, 30, 70, 70, 70, 70, 0, 100, 0, 100, 100, 0, 100]; // a U shape
		expect(pointInPolygon(50, 30, u)).toBe(false); // in the notch
		expect(pointInPolygon(15, 30, u)).toBe(true);
	});
});

describe("strokesInLasso", () => {
	it("selects strokes with most of their points inside", () => {
		const inside = line("in", 10, 10, 90, 90);
		const half = line("half", 50, 50, 130, 50); // points at x 50, 90 (inside) and 130 (outside)
		const outside = line("out", 150, 150, 200, 200);
		expect(strokesInLasso([inside, half, outside], square).map((s) => s.id)).toEqual(["in", "half"]);
	});

	it("selects a text mark by its center, and nothing for a tiny loop", () => {
		const mark: Stroke = { id: "m", color: "#ff0", width: 0, points: [], createdAt: 1, rects: [40, 40, 20, 10] };
		expect(strokesInLasso([mark], square)).toEqual([mark]);
		expect(strokesInLasso([mark], [0, 0, 1, 1])).toEqual([]);
	});
});

describe("bounds and transforms", () => {
	const s = line("a", 10, 20, 30, 40);

	it("measures the selection including line width", () => {
		expect(selectionBounds([s])).toEqual({ x: 8, y: 18, w: 24, h: 24 });
		expect(selectionBounds([])).toBeNull();
	});

	it("moves and scales points, widths and rectangles", () => {
		const moved = transformStroke(s, { dx: 5, dy: -5, scale: 1, ox: 0, oy: 0 });
		expect(moved.points.slice(0, 2)).toEqual([15, 15]);
		const big = transformStroke(s, { dx: 0, dy: 0, scale: 2, ox: 10, oy: 20 });
		expect(big.points.slice(6, 8)).toEqual([50, 60]);
		expect(big.width).toBe(4);
		expect(big.id).toBe("a");
		const mark: Stroke = { id: "m", color: "#ff0", width: 0, points: [], createdAt: 1, rects: [10, 10, 20, 5] };
		expect(transformStroke(mark, { dx: 0, dy: 0, scale: 2, ox: 0, oy: 0 }).rects).toEqual([20, 20, 40, 10]);
	});

	it("scales proportionally from a corner drag", () => {
		const b = { x: 0, y: 0, w: 100, h: 100 };
		expect(cornerScale(b, 100, 100)).toBeCloseTo(2);
		expect(cornerScale(b, -50, -50)).toBeCloseTo(0.5);
		expect(cornerScale(b, -500, -500)).toBe(0.1);
	});
});

describe("copy and paste", () => {
	it("clones with new ids at an offset, and stores copies relative to their corner", () => {
		const s = line("a", 10, 20, 30, 40);
		const [c] = cloneStrokes([s], 5, 5, 1000);
		expect(c.id).not.toBe("a");
		expect(c.createdAt).toBe(1000);
		expect(c.points.slice(0, 2)).toEqual([15, 25]);
		setInkClipboard([s]);
		expect(inkClipboard()[0].points.slice(0, 2)).toEqual([2, 2]); // bounds start at (8, 18)
	});
});
