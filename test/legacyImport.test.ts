import { describe, expect, it } from "vitest";
import { convertLegacyFiles, convertMark, convertStroke, isConflictCopy, parseLegacyFile } from "../src/legacyImport";
import { isStroke } from "../src/model";
import { HIGHLIGHTER_OPACITY } from "../src/tools";

/** A file shaped like the ones the earlier plugin wrote. */
function oldFile(extra: Record<string, unknown> = {}): string {
	return JSON.stringify({
		schemaVersion: 1,
		pageId: "pdf-abc",
		surface: "pdf",
		coordSpace: "page-css@1",
		pdfPaths: ["Books/old place.pdf", "Books/book.pdf"],
		textBoxes: [],
		images: [],
		strokes: [
			{
				id: "s1",
				tool: "pen",
				color: "#2F6DE0",
				width: 1.1,
				createdAt: 100,
				page: 2,
				layerId: "default",
				penKind: "fountain",
				pts: [10, 20, 0.5, 1, 12.345, 21, 0.75, 2],
			},
			{ id: "s2", tool: "highlighter", color: "#ffdf28", width: 8, createdAt: 50, page: 2, pts: [1, 2, 0.5, 1] },
			{ id: "bad", tool: "pen", color: "#000000", width: 1, page: 1, pts: [] },
		],
		unifiedPdfMarkup: [
			{
				id: "m1",
				kind: "highlight",
				page: 3,
				rects: [{ x: 0.5, y: 0.25, width: 0.1, height: 0.02 }],
				color: "#FFB300",
				style: "underline",
				quote: "fine alignment phase",
				text: "精对准阶段",
				sideNote: "phase：阶段",
				createdAt: 300,
			},
		],
		unifiedPdfObjects: [{ id: "o1", kind: "text" }],
		...extra,
	});
}

describe("legacy import", () => {
	it("recognizes old PDF files and sync conflict copies", () => {
		expect(parseLegacyFile(oldFile())?.pdfPaths).toEqual(["Books/old place.pdf", "Books/book.pdf"]);
		expect(parseLegacyFile(JSON.stringify({ format: "inkwell-pdf" }))).toBeNull();
		expect(parseLegacyFile("not json")).toBeNull();
		expect(parseLegacyFile(oldFile({ coordSpace: "something-else" }))).toBeNull();
		expect(isConflictCopy("a/attachment/pdf-x.conflict-1795487343397.json")).toBe(true);
		expect(isConflictCopy("a/attachment/pdf-x-3527594924.json")).toBe(false);
	});

	it("turns pen strokes into Inkwell strokes with the same id, points and pen", () => {
		const f = parseLegacyFile(oldFile());
		const s = convertStroke(f?.strokes[0] as never);
		expect(s).toEqual({
			id: "s1",
			color: "#2f6de0",
			width: 1.1,
			points: [10, 20, 0.5, 12.35, 21, 0.75],
			createdAt: 100,
			pen: "fountain",
		});
		expect(s && isStroke(s)).toBe(true);
		const hl = convertStroke(f?.strokes[1] as never);
		expect(hl?.opacity).toBe(HIGHLIGHTER_OPACITY);
		expect(hl?.pen).toBeUndefined();
		expect(convertStroke(f?.strokes[2] as never)).toBeNull();
	});

	it("turns marks into Inkwell marks in page points, with quote, note and side note", () => {
		const f = parseLegacyFile(oldFile());
		const m = convertMark(f?.marks[0] as never, { width: 600, height: 800 });
		expect(m).toEqual({
			id: "m1",
			color: "#ffb300",
			width: 0,
			points: [],
			createdAt: 300,
			rects: [300, 200, 60, 16],
			style: "underline",
			text: "fine alignment phase",
			note: "精对准阶段",
			sideNote: "phase：阶段",
		});
		expect(m && isStroke(m)).toBe(true);
		expect(convertMark({ ...(f?.marks[0] as object), kind: "note", style: undefined } as never, { width: 1, height: 1 })?.style).toBe(
			"comment",
		);
		expect(convertMark({ ...(f?.marks[0] as object), kind: "shape" } as never, { width: 1, height: 1 })).toBeNull();
	});

	it("merges several files of one PDF by id and counts what was left out", () => {
		const a = parseLegacyFile(oldFile());
		const b = parseLegacyFile(oldFile({ unifiedPdfMarkup: [], unifiedPdfObjects: [] }));
		const r = convertLegacyFiles([a, b].filter((x) => x !== null), (page) => (page === 3 ? { width: 600, height: 800 } : null));
		expect(r.strokes).toBe(2);
		expect(r.marks).toBe(1);
		expect(r.skipped).toBe(1); // the text object
		expect(r.pages.get(2)?.map((s) => s.id)).toEqual(["s2", "s1"]);
		expect(r.pages.get(3)?.[0].rects).toEqual([300, 200, 60, 16]);
		// Without a page size the mark cannot be placed and is counted as left out.
		expect(convertLegacyFiles(a ? [a] : [], () => null).skipped).toBe(2);
	});
});
