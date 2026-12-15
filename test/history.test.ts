import { describe, expect, it } from "vitest";
import { addStrokes, applyOp, eraseStrokes, History, PagedHistory, replaceStroke } from "../src/history";
import { createDoc, InkDoc, mergeDocs, PageInk, Stroke } from "../src/model";

describe("editing marks", () => {
	const mark: Stroke = { id: "m", color: "#ffb300", width: 0, points: [], createdAt: 10, rects: [0, 0, 10, 10], text: "hi" };

	it("replaces a mark with a later version that wins merges", () => {
		const doc = addStrokes(createDoc(600), [mark]).doc;
		const r = replaceStroke(doc, { ...mark, note: "important" }, 5);
		expect(r.stored!.note).toBe("important");
		expect(r.stored!.updatedAt).toBe(11); // later than createdAt even with an early clock
		expect(mergeDocs(doc, r.doc).strokes[0].note).toBe("important");
		expect(mergeDocs(r.doc, doc).strokes[0].note).toBe("important");
	});

	it("does not resurrect an erased mark", () => {
		const erased = eraseStrokes(addStrokes(createDoc(600), [mark]).doc, ["m"]);
		expect(replaceStroke(erased, { ...mark, note: "x" }).stored).toBeNull();
	});

	it("undoes and redoes an edit, each time winning over the previous version", () => {
		const h = new History();
		const doc = addStrokes(createDoc(600), [mark]).doc;
		const r = replaceStroke(doc, { ...mark, color: "#1a5cff" }, 100);
		h.record({ kind: "update", before: [doc.strokes[0]], after: [r.stored!] });
		const undone = h.undo(r.doc)!;
		expect(undone.strokes[0].color).toBe("#ffb300");
		// The other device still has the blue version; the undo must win.
		expect(mergeDocs(undone, r.doc).strokes[0].color).toBe("#ffb300");
		const redone = h.redo(undone)!;
		expect(redone.strokes[0].color).toBe("#1a5cff");
		expect(mergeDocs(redone, undone).strokes[0].color).toBe("#1a5cff");
	});
});

describe("applyOp", () => {
	it("adds, updates several strokes, and erases, reporting what really happened", () => {
		let doc: PageInk = { strokes: [], deleted: [] };
		const a = stroke("a", 1);
		const b = stroke("b", 2);
		let r = applyOp(doc, { kind: "add", strokes: [a, b] });
		doc = r.doc;
		expect(ids(doc as InkDoc)).toEqual(["a", "b"]);

		const moved = [
			{ ...a, points: [5, 5, 0.5] },
			{ ...b, points: [6, 6, 0.5] },
		];
		r = applyOp(doc, { kind: "update", before: [a, b], after: moved });
		doc = r.doc;
		expect(doc.strokes.map((s) => s.points[0])).toEqual([5, 6]);
		expect(r.op.kind === "update" && r.op.after.every((s) => s.updatedAt !== undefined)).toBe(true);

		r = applyOp(doc, { kind: "erase", strokes: [a, stroke("ghost")] });
		expect(ids(r.doc as InkDoc)).toEqual(["b"]);
		// Only strokes that existed are recorded, so undo does not invent "ghost".
		expect(r.op.kind === "erase" && r.op.strokes.map((s) => s.id)).toEqual(["a"]);
	});

	it("undoes a multi-stroke update in one step", () => {
		const h = new History();
		const a = stroke("a", 1);
		const b = stroke("b", 2);
		let doc = addStrokes(createDoc(600), [a, b]).doc;
		const r = applyOp(doc, {
			kind: "update",
			before: [a, b],
			after: [
				{ ...a, color: "#ff0000" },
				{ ...b, color: "#ff0000" },
			],
		});
		h.record(r.op);
		doc = h.undo(r.doc)!;
		expect(doc.strokes.map((s) => s.color)).toEqual(["auto", "auto"]);
	});
});

describe("PagedHistory", () => {
	function pages(): Map<number, PageInk> {
		return new Map<number, PageInk>();
	}
	const empty: PageInk = { strokes: [], deleted: [] };

	it("undoes and redoes across pages in timeline order", () => {
		const ink = pages();
		const h = new PagedHistory();
		const inkOf = (p: number) => ink.get(p) ?? empty;
		for (const [page, id] of [
			[1, "a"],
			[2, "b"],
			[1, "c"],
		] as const) {
			const r = addStrokes(inkOf(page), [stroke(id)]);
			ink.set(page, r.doc);
			h.record(page, { kind: "add", strokes: r.added });
		}
		let step = h.undo(inkOf)!;
		expect(step.page).toBe(1);
		ink.set(step.page, step.ink);
		expect(ids(ink.get(1) as InkDoc)).toEqual(["a"]);
		step = h.undo(inkOf)!;
		expect(step.page).toBe(2);
		ink.set(step.page, step.ink);
		expect(ink.get(2)!.strokes).toEqual([]);
		step = h.redo(inkOf)!;
		expect(step.page).toBe(2);
		ink.set(step.page, step.ink);
		expect(ink.get(2)!.strokes).toHaveLength(1);
		expect(h.canRedo()).toBe(true);
	});

	it("a new edit on any page clears redo everywhere", () => {
		const h = new PagedHistory();
		const r = addStrokes(empty, [stroke("a")]);
		h.record(1, { kind: "add", strokes: r.added });
		h.undo(() => r.doc);
		expect(h.canRedo()).toBe(true);
		h.record(5, { kind: "add", strokes: [stroke("z")] });
		expect(h.canRedo()).toBe(false);
		expect(h.redo(() => empty)).toBeNull();
	});
});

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
