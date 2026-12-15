/**
 * Edit operations and undo/redo.
 *
 * Erasing writes a tombstone, and tombstones are never removed (so sync merges
 * stay correct). Bringing an erased stroke back therefore re-adds it under a
 * fresh id; the operation remembers the new ids so a later redo removes the
 * right strokes.
 */

import { compareStrokes, newStrokeId, PageInk, Stroke, versionOf } from "./model";

export type Op =
	| { kind: "add"; strokes: Stroke[] }
	| { kind: "erase"; strokes: Stroke[] }
	/**
	 * Edits of existing strokes (moved, resized, recolored; a mark's notes): their
	 * versions before and after, in the same order.
	 */
	| { kind: "update"; before: Stroke[]; after: Stroke[] }
	/** Several edits that undo and redo as one step (e.g. a partial erase: remove + add pieces). */
	| { kind: "batch"; ops: Op[] };

function opIsEmpty(op: Op): boolean {
	if (op.kind === "batch") return op.ops.every(opIsEmpty);
	return op.kind === "update" ? op.after.length === 0 : op.strokes.length === 0;
}

/** Replaces several strokes; returns the versions actually stored (erased ones are skipped). */
export function replaceStrokes<T extends PageInk>(doc: T, next: readonly Stroke[]): { doc: T; stored: Stroke[] } {
	let d = doc;
	const stored: Stroke[] = [];
	for (const s of next) {
		const r = replaceStroke(d, s);
		d = r.doc;
		if (r.stored) stored.push(r.stored);
	}
	return { doc: d, stored };
}

/**
 * Applies an edit to a surface's ink and returns the result plus the op as it
 * should be recorded for undo (with the ids and versions actually stored).
 */
export function applyOp<T extends PageInk>(doc: T, op: Op): { doc: T; op: Op } {
	if (op.kind === "batch") {
		let d = doc;
		const done: Op[] = [];
		for (const sub of op.ops) {
			const r = applyOp(d, sub);
			d = r.doc;
			done.push(r.op);
		}
		return { doc: d, op: { kind: "batch", ops: done } };
	}
	if (op.kind === "add") {
		const r = addStrokes(doc, op.strokes);
		return { doc: r.doc, op: { kind: "add", strokes: r.added } };
	}
	if (op.kind === "erase") {
		const present = new Set(doc.strokes.map((s) => s.id));
		const strokes = op.strokes.filter((s) => present.has(s.id));
		return {
			doc: eraseStrokes(
				doc,
				strokes.map((s) => s.id),
			),
			op: { kind: "erase", strokes },
		};
	}
	const r = replaceStrokes(doc, op.after);
	const kept = new Set(r.stored.map((s) => s.id));
	return {
		doc: r.doc,
		op: { kind: "update", before: op.before.filter((s) => kept.has(s.id)), after: r.stored },
	};
}

/**
 * Replaces a stroke (same id) with a new version, stamped later than the one it
 * replaces so it also wins when merged with other devices. Erased strokes stay erased.
 */
export function replaceStroke<T extends PageInk>(doc: T, next: Stroke, now: number = Date.now()): { doc: T; stored: Stroke | null } {
	const i = doc.strokes.findIndex((s) => s.id === next.id);
	if (i < 0) return { doc, stored: null };
	const stored = { ...next, updatedAt: Math.max(now, versionOf(doc.strokes[i]) + 1) };
	const strokes = doc.strokes.slice();
	strokes[i] = stored;
	return { doc: { ...doc, strokes }, stored };
}

/** Adds strokes; any stroke whose id is tombstoned gets a fresh id. Returns the strokes actually added. */
export function addStrokes<T extends PageInk>(
	doc: T,
	strokes: readonly Stroke[],
	makeId: () => string = () => newStrokeId(),
): { doc: T; added: Stroke[] } {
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
export function eraseStrokes<T extends PageInk>(doc: T, ids: readonly string[]): T {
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
		if (opIsEmpty(op)) return;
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

	clearRedo(): void {
		this.redoStack = [];
	}

	undo<T extends PageInk>(doc: T, makeId?: () => string): T | null {
		const op = this.undoStack.pop();
		if (!op) return null;
		const next = this.applyInverse(doc, op, makeId);
		this.redoStack.push(op);
		return next;
	}

	redo<T extends PageInk>(doc: T, makeId?: () => string): T | null {
		const op = this.redoStack.pop();
		if (!op) return null;
		const next = this.applyForward(doc, op, makeId);
		this.undoStack.push(op);
		return next;
	}

	private applyForward<T extends PageInk>(doc: T, op: Op, makeId?: () => string): T {
		if (op.kind === "batch") {
			let d = doc;
			for (const sub of op.ops) d = this.applyForward(d, sub, makeId);
			return d;
		}
		if (op.kind === "update") return replaceStrokes(doc, op.after).doc;
		if (op.kind === "erase") return eraseStrokes(doc, op.strokes.map((s) => s.id));
		const r = addStrokes(doc, op.strokes, makeId);
		op.strokes = r.added;
		return r.doc;
	}

	private applyInverse<T extends PageInk>(doc: T, op: Op, makeId?: () => string): T {
		if (op.kind === "batch") {
			let d = doc;
			for (let i = op.ops.length - 1; i >= 0; i--) d = this.applyInverse(d, op.ops[i], makeId);
			return d;
		}
		if (op.kind === "update") return replaceStrokes(doc, op.before).doc;
		if (op.kind === "add") return eraseStrokes(doc, op.strokes.map((s) => s.id));
		const r = addStrokes(doc, op.strokes, makeId);
		op.strokes = r.added;
		return r.doc;
	}
}

/**
 * Undo/redo across several pages (a PDF): one timeline, each step tied to the
 * page it happened on.
 */
export class PagedHistory<K extends string | number = number> {
	private readonly pages = new Map<K, History>();
	private undoOrder: K[] = [];
	private redoOrder: K[] = [];

	constructor(private readonly limit = 300) {}

	private historyFor(page: K): History {
		let h = this.pages.get(page);
		if (!h) {
			h = new History(this.limit);
			this.pages.set(page, h);
		}
		return h;
	}

	record(page: K, op: Op): void {
		if (opIsEmpty(op)) return;
		for (const h of this.pages.values()) h.clearRedo();
		this.redoOrder = [];
		this.historyFor(page).record(op);
		this.undoOrder.push(page);
		if (this.undoOrder.length > this.limit) this.undoOrder.shift();
	}

	canUndo(): boolean {
		return this.undoOrder.length > 0;
	}

	canRedo(): boolean {
		return this.redoOrder.length > 0;
	}

	/** Undoes the latest step; returns the page it touched and that page's new ink. */
	undo(inkOf: (page: K) => PageInk, makeId?: () => string): { page: K; ink: PageInk } | null {
		while (this.undoOrder.length > 0) {
			const page = this.undoOrder.pop() as K;
			const ink = this.historyFor(page).undo(inkOf(page), makeId);
			if (ink) {
				this.redoOrder.push(page);
				return { page, ink };
			}
		}
		return null;
	}

	redo(inkOf: (page: K) => PageInk, makeId?: () => string): { page: K; ink: PageInk } | null {
		while (this.redoOrder.length > 0) {
			const page = this.redoOrder.pop() as K;
			const ink = this.historyFor(page).redo(inkOf(page), makeId);
			if (ink) {
				this.undoOrder.push(page);
				return { page, ink };
			}
		}
		return null;
	}
}
