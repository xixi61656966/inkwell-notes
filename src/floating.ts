/**
 * Placement of Inkwell's floating panels over the PDF reader: which margin
 * a mark's card or editor goes in, and remembered panel positions.
 * Pure module, unit tested.
 */

export type Side = "left" | "right";

/**
 * The margin beside the page for a mark's card or editor: the side nearer the
 * mark (a mark in the left half of the page goes left) when it has `need`
 * pixels of room, else the other side, else null.
 */
export function chooseSide(
	markCenterX: number,
	paperLeft: number,
	paperRight: number,
	roomLeft: number,
	roomRight: number,
	need: number,
): Side | null {
	const nearer: Side = markCenterX < (paperLeft + paperRight) / 2 ? "left" : "right";
	const room = (s: Side) => (s === "left" ? roomLeft : roomRight);
	if (room(nearer) >= need) return nearer;
	const other: Side = nearer === "left" ? "right" : "left";
	return room(other) >= need ? other : null;
}

/** A remembered panel position, relative to the room the container leaves (0 = left/top edge, 1 = right/bottom edge). */
export interface SavedPosition {
	fx: number;
	fy: number;
	/** Panel size in pixels, for panels the user can resize. */
	w?: number;
	h?: number;
}

export function isSavedPosition(v: unknown): v is SavedPosition {
	if (typeof v !== "object" || v === null) return false;
	const p = v as Record<string, unknown>;
	const unit = (x: unknown) => typeof x === "number" && x >= 0 && x <= 1;
	const size = (x: unknown) => x === undefined || (typeof x === "number" && x > 0);
	return unit(p.fx) && unit(p.fy) && size(p.w) && size(p.h);
}

/** The position to remember for a panel at (left, top) of size (w, h) in a container (cw, ch). */
export function toSaved(left: number, top: number, w: number, h: number, cw: number, ch: number): SavedPosition {
	const fx = cw - w > 0 ? left / (cw - w) : 0;
	const fy = ch - h > 0 ? top / (ch - h) : 0;
	return { fx: Math.max(0, Math.min(1, fx)), fy: Math.max(0, Math.min(1, fy)) };
}

/**
 * Where a remembered panel of size (w, h) goes in a container (cw, ch): the
 * same relative spot, kept `margin` pixels inside (and `bottom` pixels clear
 * of the container's bottom edge).
 */
export function fromSaved(
	p: SavedPosition,
	w: number,
	h: number,
	cw: number,
	ch: number,
	margin = 8,
	bottom = margin,
): { left: number; top: number } {
	const left = Math.max(margin, Math.min(p.fx * (cw - w), cw - w - margin));
	const top = Math.max(margin, Math.min(p.fy * (ch - h), ch - h - bottom));
	return { left, top };
}

/** A rectangle: x, y of its top-left corner, width and height. */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** The rectangle spanned by two corners, in either order. */
export function rectFromPoints(x1: number, y1: number, x2: number, y2: number): Rect {
	return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/**
 * A selection made on screen over a page's paper box (both in screen pixels),
 * as a region of the page in page units (page size `pageW` x `pageH`),
 * clipped to the page. Null when what is left is smaller than `minPx` screen
 * pixels either way (a tap, or a drag outside the page).
 */
export function selectionToRegion(sel: Rect, paper: Rect, pageW: number, pageH: number, minPx = 12): Rect | null {
	const left = Math.max(sel.x, paper.x);
	const top = Math.max(sel.y, paper.y);
	const right = Math.min(sel.x + sel.w, paper.x + paper.w);
	const bottom = Math.min(sel.y + sel.h, paper.y + paper.h);
	if (right - left < minPx || bottom - top < minPx || !(paper.w > 0) || !(paper.h > 0)) return null;
	const kx = pageW / paper.w;
	const ky = pageH / paper.h;
	return { x: (left - paper.x) * kx, y: (top - paper.y) * ky, w: (right - left) * kx, h: (bottom - top) * ky };
}

/**
 * Size (pixels) to show a region `w` x `h` at `scale` pixels per unit, shrunk
 * (keeping its shape) to fit in `maxW` x `maxH`, and no narrower than `minW`
 * unless that would not fit.
 */
export function fitSize(w: number, h: number, scale: number, maxW: number, maxH: number, minW = 160): { w: number; h: number } {
	if (!(w > 0) || !(h > 0)) return { w: minW, h: minW };
	let s = scale;
	s = Math.min(s, maxW / w, maxH / h);
	s = Math.max(s, Math.min(minW / w, maxH / h));
	return { w: Math.round(w * s), h: Math.round(h * s) };
}
