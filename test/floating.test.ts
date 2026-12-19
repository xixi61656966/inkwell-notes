import { describe, expect, it } from "vitest";
import { chooseSide, fitSize, fromSaved, isSavedPosition, rectFromPoints, selectionToRegion, toSaved } from "../src/floating";

describe("choosing a margin", () => {
	// Page from x=300 to x=900; 250 px free on the left, 400 on the right.
	it("puts a mark's card on the side nearer the mark when there is room", () => {
		expect(chooseSide(400, 300, 900, 250, 400, 200)).toBe("left");
		expect(chooseSide(800, 300, 900, 250, 400, 200)).toBe("right");
	});

	it("falls back to the other side, then to none", () => {
		expect(chooseSide(400, 300, 900, 250, 400, 320)).toBe("right");
		expect(chooseSide(800, 300, 900, 350, 100, 320)).toBe("left");
		expect(chooseSide(400, 300, 900, 100, 100, 110)).toBeNull();
	});
});

describe("remembered panel positions", () => {
	it("round-trips a position in the same container", () => {
		const p = toSaved(500, 120, 300, 400, 1200, 900);
		expect(fromSaved(p, 300, 400, 1200, 900)).toEqual({ left: 500, top: 120 });
	});

	it("keeps the same relative spot when the container changes size", () => {
		// At the right edge in a wide window: still at the right edge in a narrow one.
		const p = toSaved(892, 8, 300, 400, 1200, 900);
		const { left } = fromSaved(p, 300, 400, 800, 900);
		expect(left).toBe(800 - 300 - 8);
	});

	it("always stays inside the container", () => {
		const { left, top } = fromSaved({ fx: 1, fy: 1 }, 300, 400, 600, 500, 8, 70);
		expect(left).toBe(292);
		expect(top).toBe(30);
		expect(fromSaved({ fx: 0.5, fy: 0.5 }, 900, 900, 600, 500)).toEqual({ left: 8, top: 8 });
	});

	it("only accepts well-formed saved positions", () => {
		expect(isSavedPosition({ fx: 0.2, fy: 1 })).toBe(true);
		expect(isSavedPosition({ fx: 0.2, fy: 1, h: 400 })).toBe(true);
		expect(isSavedPosition({ fx: 0.2, fy: 1, w: 320, h: 400 })).toBe(true);
		expect(isSavedPosition({ fx: 0.2, fy: 1, w: -5 })).toBe(false);
		expect(isSavedPosition({ fx: 2, fy: 0 })).toBe(false);
		expect(isSavedPosition({ fx: 0.2 })).toBe(false);
		expect(isSavedPosition(null)).toBe(false);
	});
});

describe("clip regions", () => {
	// A 600 x 800 unit page shown at 300 x 400 px, its top-left at (100, 50) on screen.
	const paper = { x: 100, y: 50, w: 300, h: 400 };

	it("turns a selection into page units, in any drag direction", () => {
		const sel = rectFromPoints(250, 250, 150, 150);
		expect(sel).toEqual({ x: 150, y: 150, w: 100, h: 100 });
		expect(selectionToRegion(sel, paper, 600, 800)).toEqual({ x: 100, y: 200, w: 200, h: 200 });
	});

	it("clips to the page and ignores taps and drags beside it", () => {
		expect(selectionToRegion({ x: 0, y: 0, w: 200, h: 100 }, paper, 600, 800)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
		expect(selectionToRegion({ x: 200, y: 200, w: 5, h: 80 }, paper, 600, 800)).toBeNull();
		expect(selectionToRegion({ x: 500, y: 100, w: 80, h: 80 }, paper, 600, 800)).toBeNull();
	});

	it("sizes a window to the region's shape, within limits", () => {
		expect(fitSize(200, 100, 1.5, 1000, 1000)).toEqual({ w: 300, h: 150 });
		expect(fitSize(200, 100, 5, 500, 500)).toEqual({ w: 500, h: 250 });
		expect(fitSize(400, 100, 0.1, 1000, 1000)).toEqual({ w: 160, h: 40 });
		expect(fitSize(100, 400, 0.1, 1000, 200)).toEqual({ w: 50, h: 200 });
	});
});
