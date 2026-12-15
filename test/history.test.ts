import { describe, expect, it } from "vitest";
import { addStrokes, eraseStrokes, History } from "../src/history";
import { createDoc, InkDoc, mergeDocs, Stroke } from "../src/model";

function stroke(id: string, createdAt = 1): Stroke {
	return { id, color: "auto", width: 3, points: [0, 0, 0.5], createdAt };
}

function ids(doc: InkDoc): string[] {
	return doc.strokes.map((s) => s.id);
}

let counter = 0;
const makeId = () => `new${++counter}`;

describe("edit operations", () => {
	it("erasing removes strokes and records tombstones", () => {
		const d = eraseStrokes(addStrokes(createDoc(600), [stroke("a"), stroke("b")]).doc, ["a"]);
		expect(ids(d)).toEqual(["b"]);
		expect(d.deleted).toEqual(["a"]);
	});

	it("re-adding a tombstoned stroke gives it a fresh id", () => {
		const erased = eraseStrokes(addStrokes(createDoc(600), [stroke("a")]).doc, ["a"]);
		const r = addStrokes(erased, [stroke("a")], () => "fresh");
		expect(ids(r.doc)).toEqual(["fresh"]);
		expect(r.added[0].id).toBe("fresh");
	});
});

describe("History", () => {
	it("undoes and redoes a drawn stroke", () => {
		const h = new History();
		const r = addStrokes(createDoc(600), [stroke("a")]);
		h.record({ kind: "add", strokes: r.added });
		const undone = h.undo(r.doc, makeId)!;
		expect(ids(undone)).toEqual([]);
		const redone = h.redo(undone, makeId)!;
		expect(redone.strokes).toHaveLength(1);
		// The tombstone for "a" stays, so the redone stroke has a new id.
		expect(redone.deleted).toContain("a");
		expect(ids(redone)[0]).not.toBe("a");
		// And undoing again removes the new copy.
		expect(ids(h.undo(redone, makeId)!)).toEqual([]);
	});

	it("undoes an erase by restoring the strokes", () => {
		const h = new History();
		const start = addStrokes(createDoc(600), [stroke("a", 1), stroke("b", 2)]).doc;
		const erased = eraseStrokes(start, ["a"]);
		h.record({ kind: "erase", strokes: [stroke("a", 1)] });
		const undone = h.undo(erased, makeId)!;
		expect(undone.strokes).toHaveLength(2);
		const redone = h.redo(undone, makeId)!;
		expect(ids(redone)).toEqual(["b"]);
	});

	it("an undo survives a sync merge with the older version", () => {
		const h = new History();
		const r = addStrokes(createDoc(600), [stroke("a")]);
		h.record({ kind: "add", strokes: r.added });
		const undone = h.undo(r.doc, makeId)!;
		// The other device still has "a"; merging must not bring it back.
		expect(ids(mergeDocs(undone, r.doc))).toEqual([]);
	});

	it("clears redo after a new edit and reports availability", () => {
		const h = new History();
		expect(h.canUndo()).toBe(false);
		expect(h.undo(createDoc(600))).toBeNull();
		h.record({ kind: "add", strokes: [stroke("a")] });
		h.undo(addStrokes(createDoc(600), [stroke("a")]).doc, makeId);
		expect(h.canRedo()).toBe(true);
		h.record({ kind: "add", strokes: [stroke("b")] });
		expect(h.canRedo()).toBe(false);
	});

	it("ignores empty operations and caps its size", () => {
		const h = new History(2);
		h.record({ kind: "erase", strokes: [] });
		expect(h.canUndo()).toBe(false);
		for (const id of ["a", "b", "c"]) h.record({ kind: "add", strokes: [stroke(id)] });
		let d = addStrokes(createDoc(600), [stroke("a"), stroke("b"), stroke("c")]).doc;
		d = h.undo(d)!;
		d = h.undo(d)!;
		expect(h.undo(d)).toBeNull();
		expect(ids(d)).toEqual(["a"]);
	});
});
