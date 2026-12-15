import { describe, expect, it } from "vitest";
import { excerpt, filterMarks, listMarks, markStyleOf } from "../src/marks";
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
