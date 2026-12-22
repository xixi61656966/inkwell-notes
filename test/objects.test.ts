import { describe, expect, it } from "vitest";
import { strokeBounds, strokeHit } from "../src/geometry";
import { strokesInLasso, transformStroke } from "../src/lasso";
import { createDoc, isStroke } from "../src/model";
import { canvasToPdf } from "../src/pdfExport";
import {
	createImageObject,
	createTextObject,
	imageBox,
	imageExtension,
	isImagePath,
	objectAt,
	retextObject,
	TEXT_LINE_HEIGHT,
	textObjectAt,
	wrapText,
} from "../src/objects";
import { eraseFromStroke } from "../src/partialErase";

/** Every character is 10 units wide. */
const measure = (s: string) => Array.from(s).length * 10;

describe("wrapText", () => {
	it("keeps short lines and explicit newlines", () => {
		expect(wrapText("ab\ncd", 100, measure)).toEqual(["ab", "cd"]);
		expect(wrapText("", 100, measure)).toEqual([""]);
	});

	it("breaks between words", () => {
		expect(wrapText("hello big world", 100, measure)).toEqual(["hello big", "world"]);
	});

	it("cuts a word that is wider than the line", () => {
		expect(wrapText("abcdefghijkl", 50, measure)).toEqual(["abcde", "fghij", "kl"]);
	});

	it("breaks between CJK characters", () => {
		expect(wrapText("手写笔记插件很好用", 40, measure)).toEqual(["手写笔记", "插件很好", "用"]);
	});

	it("mixes CJK and Latin text", () => {
		expect(wrapText("用 Obsidian 写", 60, measure)).toEqual(["用", "Obsidi", "an 写"]);
	});
});

describe("text objects", () => {
	it("are valid strokes sized to their text", () => {
		const s = createTextObject("hi there", 10, 20, 20, "auto", 1000, measure, 5);
		expect(isStroke(s)).toBe(true);
		expect(s.box).toEqual([10, 20, 81, 20 * TEXT_LINE_HEIGHT]);
		const b = strokeBounds(s);
		expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([10, 20, 91, 47]);
	});

	it("wrap at the given width and grow taller", () => {
		const s = createTextObject("aaaa bbbb", 0, 0, 10, "auto", 50, measure);
		expect(s.box?.[2]).toBe(41);
		expect(s.box?.[3]).toBeCloseTo(2 * 10 * TEXT_LINE_HEIGHT);
		const longer = retextObject(s, "aaaa bbbb cccc", measure, 9);
		expect(longer.box?.[2]).toBe(41);
		expect(longer.box?.[3]).toBeCloseTo(3 * 10 * TEXT_LINE_HEIGHT);
		expect(longer.updatedAt).toBe(9);
	});

	it("are found, hit, lassoed, erased whole and scaled with their font", () => {
		const s = createTextObject("note", 100, 100, 20, "#ff0000", 1000, measure);
		expect(textObjectAt([s], 110, 110)?.id).toBe(s.id);
		expect(textObjectAt([s], 90, 110)).toBeNull();
		expect(strokeHit(s, 105, 105, 1)).toBe(true);
		expect(strokesInLasso([s], [0, 0, 300, 0, 300, 300, 0, 300])).toHaveLength(1);
		expect(eraseFromStroke(s, 0, 0, 105, 105, 2)).toEqual([]);
		expect(eraseFromStroke(s, 0, 0, 10, 10, 2)).toBeNull();
		const big = transformStroke(s, { dx: 0, dy: 0, scale: 2, ox: 100, oy: 100 });
		expect(big.fontSize).toBe(40);
		expect(big.box?.slice(0, 3)).toEqual([100, 100, 2 * (s.box?.[2] ?? 0)]);
	});

	it("reject malformed objects", () => {
		const s = createTextObject("x", 0, 0, 20, "auto", 100, measure);
		expect(isStroke({ ...s, box: [0, 0, -1, 5] })).toBe(false);
		expect(isStroke({ ...s, fontSize: undefined })).toBe(false);
		expect(isStroke({ ...s, object: "video" })).toBe(false);
	});
});

describe("PDF export of objects", () => {
	// A 1×1 transparent PNG.
	const PNG = Uint8Array.from(
		atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
		(c) => c.charCodeAt(0),
	);

	it("embeds text boxes and images as pictures, and skips ones that fail", async () => {
		const doc = createDoc(500);
		doc.strokes = [
			createTextObject("hello", 10, 10, 20, "auto", 500, measure),
			createImageObject("missing.png", [0, 100, 50, 50]),
		];
		const asked: string[] = [];
		const bytes = await canvasToPdf(doc, async (s) => {
			asked.push(s.object ?? "");
			return s.object === "text" ? PNG : null;
		});
		expect(asked.sort()).toEqual(["image", "text"]);
		const text = new TextDecoder("latin1").decode(bytes);
		// One picture (pdf-lib stores its transparency as a second image, the soft mask).
		expect(text.match(/\/SMask \d+ 0 R/g)?.length).toBe(1);
		expect(text.match(/\/Subtype \/Image/g)?.length).toBe(2);
	});
});

describe("image objects", () => {
	it("fit inside the limits and keep their proportions", () => {
		expect(imageBox(400, 200, 500, 500, 1000, 1000)).toEqual([300, 400, 400, 200]);
		expect(imageBox(2000, 1000, 500, 500, 500, 500)).toEqual([250, 375, 500, 250]);
		expect(imageBox(1000, 2000, 0, 0, 800, 400)).toEqual([-100, -200, 200, 400]);
	});

	it("are valid strokes with a source", () => {
		const s = createImageObject("Attachments/a.png", [0, 0, 10, 10]);
		expect(isStroke(s)).toBe(true);
		expect(isStroke({ ...s, src: "" })).toBe(false);
	});

	it("are grabbed under text boxes, topmost first", () => {
		const a = createImageObject("a.png", [0, 0, 100, 100]);
		const b = createImageObject("b.png", [50, 50, 100, 100]);
		const text = createTextObject("x", 60, 60, 20, "auto", 100, measure);
		expect(objectAt([a, b], 70, 70)?.id).toBe(b.id);
		expect(objectAt([a, b], 10, 10)?.id).toBe(a.id);
		expect(objectAt([text, a, b], 62, 62)?.id).toBe(text.id);
		expect(objectAt([a, b], 300, 300)).toBeNull();
	});

	it("recognizes image files", () => {
		expect(isImagePath("a/b.PNG")).toBe(true);
		expect(isImagePath("a/b.jpeg")).toBe(true);
		expect(isImagePath("a/b.md")).toBe(false);
	});

	it("gives pasted images an extension that can be inserted", () => {
		expect(imageExtension("image/png")).toBe("png");
		expect(imageExtension("image/jpeg")).toBe("jpg");
		expect(imageExtension("image/svg+xml")).toBe("svg");
		expect(imageExtension("IMAGE/WEBP")).toBe("webp");
		expect(imageExtension("image/heic")).toBeNull();
		expect(imageExtension("text/html")).toBeNull();
		expect(imageExtension("")).toBeNull();
	});
});
