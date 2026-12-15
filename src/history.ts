/**
 * Edit operations and undo/redo.
 *
 * Erasing writes a tombstone, and tombstones are never removed (so sync merges
 * stay correct). Bringing an erased stroke back therefore re-adds it under a
 * fresh id; the operation remembers the new ids so a later redo removes the
 * right strokes.
 */

import { compareStrokes, InkDoc, newStrokeId, Stroke } from "./model";

export type Op = { kind: "add"; strokes: Stroke[] } | { kind: "erase"; strokes: Stroke[] };

/** Adds strokes; any stroke whose id is tombstoned gets a fresh id. Returns the strokes actually added. */
export function addStrokes(
	doc: InkDoc,
	strokes: readonly Stroke[],
	makeId: () => string = () => newStrokeId(),
): { doc: InkDoc; added: Stroke[] } {
	const deleted = new Set(doc.deleted);
	const present = new Set(doc.strokes.map((s) => s.id));
	const added: Stroke[] = [];
	for (const s of strokes) {
		let copy = s;
		if (deleted.has(s.id) || present.has(s.id)) copy = { ...s, id: makeId() };
		present.add(copy.id);
		added.push(copy);
	}
	return {
		doc: { ...doc, strokes: [...doc.strokes, ...added].sort(compareStrokes) },
		added,
	};
}

/** Removes strokes by id and records tombstones for them. */
export function eraseStrokes(doc: InkDoc, ids: readonly string[]): InkDoc {
	if (ids.length === 0) return doc;
	const remove = new Set(ids);
	const deleted = new Set(doc.deleted);
	for (const id of ids) deleted.add(id);
	return {
		...doc,
		strokes: doc.strokes.filter((s) => !remove.has(s.id)),
		deleted: [...deleted].sort(),
	};
}

export class History {
	private undoStack: Op[] = [];
	private redoStack: Op[] = [];

	constructor(private readonly limit = 200) {}

	record(op: Op): void {
		if (op.strokes.length === 0) return;
		this.undoStack.push(op);
		if (this.undoStack.length > this.limit) this.undoStack.shift();
		this.redoStack = [];
	}

	canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	undo(doc: InkDoc, makeId?: () => string): InkDoc | null {
		const op = this.undoStack.pop();
		if (!op) return null;
		const next = this.applyInverse(doc, op, makeId);
		this.redoStack.push(op);
		return next;
	}

	redo(doc: InkDoc, makeId?: () => string): InkDoc | null {
		const op = this.redoStack.pop();
		if (!op) return null;
		const next = this.applyForward(doc, op, makeId);
		this.undoStack.push(op);
		return next;
	}

	private applyForward(doc: InkDoc, op: Op, makeId?: () => string): InkDoc {
		if (op.kind === "erase") return eraseStrokes(doc, op.strokes.map((s) => s.id));
		const r = addStrokes(doc, op.strokes, makeId);
		op.strokes = r.added;
		return r.doc;
	}

	private applyInverse(doc: InkDoc, op: Op, makeId?: () => string): InkDoc {
		if (op.kind === "add") return eraseStrokes(doc, op.strokes.map((s) => s.id));
		const r = addStrokes(doc, op.strokes, makeId);
		op.strokes = r.added;
		return r.doc;
	}
}
