import { describe, expect, it } from "vitest";
import { findInBoxes, hitContext, hitRects, normalizeQuery } from "../src/textSearch";
import { TextBox } from "../src/textSelect";

/** A run on line `line` (20 pt apart), 10 pt per character. */
function run(str: string, x: number, line: number, eol = false): TextBox {
	return { str, x, y: line * 20, w: str.length * 10, h: 12, eol };
}

describe("text search", () => {
	const page = [
		run("Gear drives are the most ", 0, 0),
		run("widely used drives.", 250, 0, true),
		run("齿轮传动的主要", 0, 1, true),
		run("特点：效率高、GEAR ratio", 0, 2, true),
	];

	it("finds every match, ignoring case", () => {
		const hits = findInBoxes(page, "gear");
		expect(hits).toHaveLength(2);
		expect(hits[0]).toEqual({ start: { item: 0, index: 0 }, end: { item: 0, index: 4 } });
		expect(hits[1].start.item).toBe(3);
	});

	it("matches across runs and line breaks, also in Chinese", () => {
		const hits = findInBoxes(page, "主要特点");
		expect(hits).toHaveLength(1);
		expect(hits[0]).toEqual({ start: { item: 2, index: 5 }, end: { item: 3, index: 2 } });
		expect(findInBoxes(page, "most widely")).toHaveLength(1);
	});

	it("ignores whitespace and full-width forms in the query", () => {
		expect(normalizeQuery(" ＧＥＡＲ  Drives ")).toBe("geardrives");
		expect(findInBoxes(page, "ＧＥＡＲ")).toHaveLength(2);
		expect(findInBoxes(page, "   ")).toEqual([]);
		expect(findInBoxes(page, "missing")).toEqual([]);
	});

	it("gives the rectangles of a match, one per line", () => {
		const [hit] = findInBoxes(page, "主要特点");
		const rects = hitRects(page, hit);
		expect(rects).toHaveLength(8);
		expect(rects.slice(0, 4)).toEqual([50, 20, 20, 12]);
		// In a run that mixes both, Chinese characters take more room than Latin letters.
		expect(rects.slice(4).map(Math.round)).toEqual([0, 40, 29, 12]);
	});

	it("shows the match with text around it", () => {
		const [hit] = findInBoxes(page, "widely");
		const c = hitContext(page, hit, 10);
		expect(c.match).toBe("widely");
		expect(c.before).toBe("…the most ");
		expect(c.after).toBe(" used driv…");
	});

	it("joins Chinese lines without a space, but not across a paragraph", () => {
		const boxes = [run("导向销再带着镜筒", 0, 0, true), run("笔直地前进。", 0, 1, true), run("怎样选择螺纹", 0, 3, true)];
		const [hit] = findInBoxes(boxes, "导向销");
		expect(hitContext(boxes, hit, 40).after).toBe("再带着镜筒笔直地前进。 怎样选择螺纹");
	});
});
