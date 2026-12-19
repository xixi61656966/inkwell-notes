import { describe, expect, it } from "vitest";
import {
	estimateCardHeight,
	excerpt,
	filterMarks,
	hasNote,
	listMarks,
	markCenterX,
	markSpan,
	markStyleOf,
	tabLanes,
} from "../src/marks";
import { MarkStyle, Stroke } from "../src/model";
import { createPdfDoc, withPageInk } from "../src/pdfModel";

function mark(id: string, y: number, extra: Partial<Stroke> = {}): Stroke {
	return { id, color: "#ffb300", width: 0, points: [], createdAt: 1, rects: [10, y, 50, 10], ...extra };
}
const ink: Stroke = { id: "ink", color: "auto", width: 2, points: [0, 0, 0.5], createdAt: 1 };

const names: Record<MarkStyle, string> = {
	highlight: "Highlight",
	underline: "Underline",
	dashed: "Dashed",
	dotted: "Dotted",
	strike: "Strikethrough",
	box: "Box",
	comment: "Comment",
};

let doc = createPdfDoc("a.pdf");
doc = withPageInk(doc, 3, { strokes: [mark("c", 200, { text: "Gradient descent", note: "key idea" }), ink], deleted: [] });
doc = withPageInk(doc, 1, {
	strokes: [mark("b", 300, { style: "underline", sideNote: "check later" }), mark("a", 100, { text: "Intro" })],
	deleted: [],
});

describe("listMarks", () => {
	it("lists only text marks, by page then position", () => {
		expect(listMarks(doc).map((e) => `${e.page}:${e.mark.id}`)).toEqual(["1:a", "1:b", "3:c"]);
	});
});

describe("filterMarks", () => {
	const all = listMarks(doc);
	const ids = (q: string) => filterMarks(all, q, (s) => names[s]).map((e) => e.mark.id);

	it("returns everything for an empty query", () => {
		expect(ids("  ")).toEqual(["a", "b", "c"]);
	});

	it("matches quoted text, notes and side notes, ignoring case", () => {
		expect(ids("gradient")).toEqual(["c"]);
		expect(ids("KEY")).toEqual(["c"]);
		expect(ids("later")).toEqual(["b"]);
	});

	it("matches pages and style names", () => {
		expect(ids("p.3")).toEqual(["c"]);
		expect(ids("p1")).toEqual(["a", "b"]);
		expect(ids("underline")).toEqual(["b"]);
		expect(ids("Highlight")).toEqual(["a", "c"]);
	});
});

describe("helpers", () => {
	it("defaults the style to highlight", () => {
		expect(markStyleOf(mark("x", 0))).toBe("highlight");
		expect(markStyleOf(mark("x", 0, { style: "box" }))).toBe("box");
	});

	it("shortens text to one line", () => {
		expect(excerpt("a\n b   c", 10)).toBe("a b c");
		expect(excerpt("abcdefghij", 5)).toBe("abcd…");
	});
});

describe("side cards", () => {
	it("knows which marks have notes and where their lines are", () => {
		expect(hasNote(mark("a", 0))).toBe(false);
		expect(hasNote(mark("a", 0, { sideNote: "x" }))).toBe(true);
		expect(markSpan(mark("a", 0, { rects: [0, 30, 10, 10, 0, 44, 10, 12] }))).toEqual({ top: 30, bottom: 56 });
		expect(markSpan(ink)).toBeNull();
	});

	it("estimates taller cards for longer notes and narrower widths", () => {
		const short = mark("a", 0, { text: "引用", note: "短" });
		const long = mark("b", 0, { text: "引用", note: "很长的笔记".repeat(60) });
		expect(estimateCardHeight(long, 240)).toBeGreaterThan(estimateCardHeight(short, 240) + 200);
		expect(estimateCardHeight(long, 120)).toBeGreaterThan(estimateCardHeight(long, 240));
		expect(estimateCardHeight(mark("c", 0), 200)).toBeLessThan(80);
		// A quote shows at most 4 lines, however long it is.
		const quoted = mark("q", 0, { text: "很长的原文".repeat(40), note: "n" });
		expect(estimateCardHeight(quoted, 120)).toBeLessThan(200);
	});
});
describe("mark center", () => {
	it("is the middle of all of a mark's rectangles", () => {
		expect(markCenterX(mark("a", 0))).toBe(35);
		expect(markCenterX(mark("b", 0, { rects: [100, 0, 50, 10, 20, 12, 30, 10] }))).toBe(85);
		expect(markCenterX(ink)).toBeNull();
	});
});
describe("tab lanes", () => {
	it("puts tabs on the same lines side by side and reuses free lanes", () => {
		const spans = [
			{ top: 0, bottom: 20 },
			{ top: 5, bottom: 18 },
			{ top: 30, bottom: 50 },
			{ top: 10, bottom: 40 },
		];
		expect(tabLanes(spans)).toEqual([0, 1, 0, 2]);
		expect(tabLanes([])).toEqual([]);
	});
});