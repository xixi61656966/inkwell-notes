import { describe, expect, it } from "vitest";
import { InkFormatError, Stroke } from "../src/model";
import {
	addBlankPage,
	blankKey,
	removeBlankPage,
	createPdfDoc,
	hashPath,
	mergePdfDocs,
	pageInk,
	parsePdfDoc,
	pdfInkPath,
	pdfInkPathIn,
	attachmentFolderFor,
	samePdfContent,
	serializePdfDoc,
	withPageInk,
} from "../src/pdfModel";

function stroke(id: string, createdAt = 1): Stroke {
	return { id, color: "auto", width: 2, points: [10, 20, 0.5, 30, 40, 0.5], createdAt };
}

describe("PDF ink document", () => {
	it("round-trips, omitting empty pages", () => {
		let d = createPdfDoc("Papers/a.pdf");
		d = withPageInk(d, 3, { strokes: [stroke("x")], deleted: ["old"] });
		d = withPageInk(d, 1, { strokes: [stroke("y")], deleted: [] });
		d = withPageInk(d, 2, { strokes: [], deleted: [] });
		const text = serializePdfDoc(d);
		expect(() => JSON.parse(text)).not.toThrow();
		const back = parsePdfDoc(text);
		expect(back).toEqual(d);
		expect(Object.keys(back.pages)).toEqual(["1", "3"]);
		expect(text.indexOf('"1"')).toBeLessThan(text.indexOf('"3"'));
	});

	it("round-trips an empty document", () => {
		const d = createPdfDoc("a.pdf");
		expect(parsePdfDoc(serializePdfDoc(d))).toEqual(d);
	});

	it("rejects foreign and newer files and drops bad page keys", () => {
		expect(() => parsePdfDoc("")).toThrow(InkFormatError);
		expect(() => parsePdfDoc('{"format":"inkwell","version":1}')).toThrow(InkFormatError);
		expect(() => parsePdfDoc('{"format":"inkwell-pdf","version":9}')).toThrow(/version/);
		const odd = JSON.stringify({ format: "inkwell-pdf", version: 1, pdf: "a.pdf", pages: { "0": { strokes: [stroke("z")] }, x: {}, "2": { strokes: [stroke("k")] } } });
		expect(Object.keys(parsePdfDoc(odd).pages)).toEqual(["2"]);
	});

	it("reads missing pages as empty", () => {
		expect(pageInk(createPdfDoc("a.pdf"), 7)).toEqual({ strokes: [], deleted: [] });
	});

	it("merges page by page, commutatively", () => {
		const a = withPageInk(withPageInk(createPdfDoc("a.pdf"), 1, { strokes: [stroke("p1a")], deleted: [] }), 2, {
			strokes: [stroke("p2")],
			deleted: [],
		});
		const b = withPageInk(createPdfDoc("a.pdf"), 1, { strokes: [stroke("p1b", 2)], deleted: [] });
		const erasedOnB = withPageInk(b, 2, { strokes: [], deleted: ["p2"] });
		const m = mergePdfDocs(a, erasedOnB);
		expect(pageInk(m, 1).strokes.map((s) => s.id)).toEqual(["p1a", "p1b"]);
		expect(pageInk(m, 2).strokes).toEqual([]);
		expect(pageInk(m, 2).deleted).toEqual(["p2"]);
		expect(samePdfContent(m, mergePdfDocs(erasedOnB, a))).toBe(true);
		expect(samePdfContent(mergePdfDocs(m, m), m)).toBe(true);
	});
});

describe("blank pages", () => {
	it("round-trip with their ink and stay ordered by position", () => {
		let d = createPdfDoc("a.pdf");
		d = addBlankPage(d, { id: "late", after: 5, createdAt: 2 });
		d = addBlankPage(d, { id: "early", after: 2, createdAt: 9 });
		d = withPageInk(d, blankKey("early"), { strokes: [stroke("s")], deleted: [] });
		expect(d.blanks.map((b) => b.id)).toEqual(["early", "late"]);
		const back = parsePdfDoc(serializePdfDoc(d));
		expect(back).toEqual(d);
		expect(pageInk(back, "b:early").strokes).toHaveLength(1);
	});

	it("merge additions from both devices and keep removals", () => {
		const base = addBlankPage(createPdfDoc("a.pdf"), { id: "x", after: 1, createdAt: 1 });
		const a = addBlankPage(base, { id: "y", after: 3, createdAt: 2 });
		const b = removeBlankPage(base, "x");
		const m = mergePdfDocs(a, b);
		expect(m.blanks.map((p) => p.id)).toEqual(["y"]);
		expect(m.blanksDeleted).toEqual(["x"]);
		expect(samePdfContent(m, mergePdfDocs(b, a))).toBe(true);
		// A removed page does not come back when re-added by a stale copy.
		expect(addBlankPage(m, { id: "x", after: 1, createdAt: 1 }).blanks.map((p) => p.id)).toEqual(["y"]);
	});

	it("reads files from before blank pages existed", () => {
		const old = JSON.stringify({ format: "inkwell-pdf", version: 1, pdf: "a.pdf", pages: {} });
		const d = parsePdfDoc(old);
		expect(d.blanks).toEqual([]);
		expect(d.blanksDeleted).toEqual([]);
	});
});

describe("ink file location", () => {
	it("is stable per path and differs for same-named PDFs", () => {
		expect(hashPath("a/b.pdf")).toBe(hashPath("a/b.pdf"));
		expect(hashPath("a/b.pdf")).not.toBe(hashPath("c/b.pdf"));
		expect(hashPath("x")).toMatch(/^[0-9a-f]{8}$/);
	});

	it("lives under <folder>/PDF with a readable name", () => {
		const p = pdfInkPath("Inkwell", "Papers/Deep Learning.pdf");
		expect(p).toMatch(/^Inkwell\/PDF\/Deep Learning-[0-9a-f]{8}\.json$/);
		expect(pdfInkPath("Inkwell", "a/Weird:name?.PDF")).toMatch(/^Inkwell\/PDF\/Weird_name_-[0-9a-f]{8}\.json$/);
		expect(pdfInkPath("", "x.pdf")).toMatch(/^PDF\/x-/);
	});

	it("finds Obsidian's attachment folder for a PDF", () => {
		expect(attachmentFolderFor("./attachment", "Books/Deep/a.pdf")).toBe("Books/Deep/attachment");
		expect(attachmentFolderFor("./attachment", "a.pdf")).toBe("attachment");
		expect(attachmentFolderFor("./", "Books/a.pdf")).toBe("Books");
		expect(attachmentFolderFor("/", "Books/a.pdf")).toBe("");
		expect(attachmentFolderFor("", "Books/a.pdf")).toBe("");
		expect(attachmentFolderFor("Files/Attachments", "Books/a.pdf")).toBe("Files/Attachments");
	});

	it("names ink files in an attachment folder", () => {
		expect(pdfInkPathIn("Books/attachment", "Books/Deep Learning.pdf")).toMatch(
			/^Books\/attachment\/Deep Learning-[0-9a-f]{8}\.inkwell\.json$/,
		);
		expect(pdfInkPathIn("", "x.pdf")).toMatch(/^x-[0-9a-f]{8}\.inkwell\.json$/);
	});
});
