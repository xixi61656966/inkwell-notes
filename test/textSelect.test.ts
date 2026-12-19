import { describe, expect, it } from "vitest";
import {
	caretAt,
	multiplyTransform,
	roundRects,
	selectBetween,
	selectionToPageRects,
	TextBox,
	textBoxes,
} from "../src/textSelect";

// A US-letter page: PDF.js scale-1 viewport flips y.
const PAGE_H = 792;
const VIEWPORT = [1, 0, 0, -1, 0, PAGE_H];

/** A PDF.js-style text item at baseline (x, yFromBottom) with font size `size`. */
function item(str: string, x: number, yFromBottom: number, size: number, width: number, hasEOL = false) {
	return { str, transform: [size, 0, 0, size, x, yFromBottom], width, hasEOL };
}

describe("textBoxes", () => {
	it("converts PDF text items to top-left boxes", () => {
		const [b] = textBoxes([item("Hello", 72, 700, 10, 25)], VIEWPORT);
		expect(b.str).toBe("Hello");
		expect(b.x).toBe(72);
		expect(b.w).toBe(25);
		// Baseline at 792 - 700 = 92; the box spans above and a little below it.
		expect(b.y).toBeCloseTo(92 - 8.5);
		expect(b.y + b.h).toBeCloseTo(92 + 2.2);
	});

	it("skips empty and rotated runs but keeps their line ends", () => {
		const boxes = textBoxes(
			[
				item("A", 0, 700, 10, 6),
				{ str: "", transform: [10, 0, 0, 10, 0, 0], width: 0, hasEOL: true },
				{ str: "rot", transform: [0, 10, -10, 0, 50, 50], width: 15 },
				item("B", 0, 680, 10, 6),
			],
			VIEWPORT,
		);
		expect(boxes.map((b) => b.str)).toEqual(["A", "B"]);
		expect(boxes[0].eol).toBe(true);
	});

	it("multiplies transforms like PDF.js", () => {
		expect(multiplyTransform([2, 0, 0, 2, 10, 20], [1, 0, 0, 1, 3, 4])).toEqual([2, 0, 0, 2, 16, 28]);
	});
});

describe("selectionToPageRects", () => {
	// A page 612 x 792 points shown at 2 CSS px per point, 100 px from the window's left/top.
	const paper = { left: 100, top: 100, width: 1224, height: 1584 };

	it("converts to page points and merges pieces of one line", () => {
		const rects = selectionToPageRects(
			[
				{ left: 300, top: 200, width: 100, height: 24 },
				{ left: 400, top: 201, width: 60, height: 23 }, // same line, next span
				{ left: 140, top: 240, width: 200, height: 24 }, // next line
			],
			paper,
			612,
			792,
		);
		expect(roundRects(rects)).toEqual([100, 50, 80, 12, 20, 70, 100, 12]);
	});

	it("clips to the page and drops empty or outside rectangles", () => {
		const rects = selectionToPageRects(
			[
				{ left: 0, top: 200, width: 200, height: 24 }, // starts left of the page
				{ left: 2000, top: 200, width: 50, height: 24 }, // outside
				{ left: 300, top: 300, width: 0.2, height: 24 }, // empty
			],
			paper,
			612,
			792,
		);
		expect(roundRects(rects)).toEqual([0, 50, 50, 12]);
		expect(selectionToPageRects([{ left: 1, top: 1, width: 5, height: 5 }], { ...paper, width: 0 }, 612, 792)).toEqual([]);
	});
});

describe("selection", () => {
	// Two lines: "Hello world" split into two runs, then "Second line".
	const boxes: TextBox[] = [
		{ str: "Hello ", x: 100, y: 100, w: 60, h: 12, eol: false },
		{ str: "world", x: 160, y: 100, w: 50, h: 12, eol: true },
		{ str: "Second line", x: 100, y: 120, w: 110, h: 12, eol: true },
	];

	it("finds the caret on the nearest line", () => {
		expect(caretAt(boxes, 100, 105)).toEqual({ item: 0, index: 0 });
		expect(caretAt(boxes, 194, 106)).toEqual({ item: 1, index: 3 }); // after "wor"
		expect(caretAt(boxes, 186, 106)).toEqual({ item: 1, index: 2 }); // "wo" is more than half of "world"
		expect(caretAt(boxes, 500, 125)).toEqual({ item: 2, index: 11 }); // past the end of line 2
		expect(caretAt([], 0, 0)).toBeNull();
	});

	it("selects within a line and merges touching runs into one rectangle", () => {
		const sel = selectBetween(boxes, { item: 0, index: 0 }, { item: 1, index: 5 });
		expect(sel.text).toBe("Hello world");
		expect(roundRects(sel.rects)).toEqual([100, 100, 110, 12]);
	});

	it("selects across lines in either drag direction", () => {
		const a = { item: 1, index: 0 };
		const b = { item: 2, index: 6 };
		const forward = selectBetween(boxes, a, b);
		const backward = selectBetween(boxes, b, a);
		expect(forward).toEqual(backward);
		expect(forward.text).toBe("world\nSecond");
		expect(forward.rects).toHaveLength(8); // one rectangle per line
		expect(forward.rects[5]).toBe(120);
	});

	it("selects nothing for a click without dragging", () => {
		const c = { item: 0, index: 2 };
		expect(selectBetween(boxes, c, c)).toEqual({ rects: [], text: "" });
	});
});
