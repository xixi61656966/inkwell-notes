import { describe, expect, it } from "vitest";
import { addStrokes, applyOp, History } from "../src/history";
import { createDoc, Stroke } from "../src/model";
import { eraseFromStroke, resample } from "../src/partialErase";

let n = 0;
const makeId = () => `p${++n}`;

const line: Stroke = { id: "L", color: "#e03e3e", width: 2, points: [0, 0, 0.5, 100, 0, 0.5], createdAt: 5 };

describe("resample", () => {
	it("adds points so neighbours are close enough", () => {
		const r = resample(line.points, 10);
		expect(r.length / 3).toBe(11);
		expect(r.slice(-3)).toEqual([100, 0, 0.5]);
	});
});

describe("eraseFromStroke", () => {
	it("cuts a line in two when the eraser crosses its middle", () => {
		const pieces = eraseFromStroke(line, 50, -20, 50, 20, 5, makeId)!;
		expect(pieces).toHaveLength(2);
		const [a, b] = pieces;
		expect(a.points[0]).toBe(0);
		expect(Math.max(...a.points.filter((_, i) => i % 3 === 0))).toBeLessThan(45);
		expect(Math.min(...b.points.filter((_, i) => i % 3 === 0))).toBeGreaterThan(55);
		// Same look and drawing order, new identity.
		expect(a.color).toBe("#e03e3e");
		expect(a.createdAt).toBe(5);
		expect(a.id).not.toBe("L");
	});

	it("shortens a line when erasing its end, and removes it when erasing all of it", () => {
		expect(eraseFromStroke(line, 100, -10, 100, 10, 5, makeId)).toHaveLength(1);
		expect(eraseFromStroke(line, -10, 0, 110, 0, 5, makeId)).toEqual([]);
	});

	it("leaves strokes the eraser misses", () => {
		expect(eraseFromStroke(line, 50, 30, 60, 40, 5, makeId)).toBeNull();
	});

	it("treats text marks as a whole", () => {
		const mark: Stroke = { id: "m", color: "#ff0", width: 0, points: [], createdAt: 1, rects: [0, 0, 50, 10] };
		expect(eraseFromStroke(mark, 25, -10, 25, 20, 2, makeId)).toEqual([]);
		expect(eraseFromStroke(mark, 100, 100, 110, 110, 2, makeId)).toBeNull();
	});
});

describe("partial erase as one undo step", () => {
	it("undoes the removal and the added pieces together", () => {
		const h = new History();
		let doc = addStrokes(createDoc(600), [line]).doc;
		const pieces = eraseFromStroke(line, 50, -20, 50, 20, 5, makeId)!;
		const r = applyOp(doc, { kind: "batch", ops: [{ kind: "erase", strokes: [line] }, { kind: "add", strokes: pieces }] });
		h.record(r.op);
		doc = r.doc;
		expect(doc.strokes).toHaveLength(2);
		doc = h.undo(doc)!;
		expect(doc.strokes).toHaveLength(1);
		expect(doc.strokes[0].points).toEqual(line.points);
		doc = h.redo(doc)!;
		expect(doc.strokes).toHaveLength(2);
	});
});
