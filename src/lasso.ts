/** Lasso selection: choosing strokes inside a drawn loop and moving or resizing them. Pure, unit tested. */

import { strokeBounds } from "./geometry";
import { newStrokeId, Stroke } from "./model";

/** Ray-casting test: is (x, y) inside the polygon given as a flat x, y list? */
export function pointInPolygon(x: number, y: number, poly: readonly number[]): boolean {
	let inside = false;
	const n = poly.length / 2;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		const xi = poly[2 * i];
		const yi = poly[2 * i + 1];
		const xj = poly[2 * j];
		const yj = poly[2 * j + 1];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/**
 * Strokes the lasso encloses: at least half of a stroke's points (or the
 * center of a text mark) must be inside the loop.
 */
export function strokesInLasso(strokes: readonly Stroke[], poly: readonly number[]): Stroke[] {
	if (poly.length < 6) return [];
	return strokes.filter((s) => {
		if (s.rects || s.box) {
			const b = strokeBounds(s);
			return pointInPolygon((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, poly);
		}
		const p = s.points;
		const n = p.length / 3;
		if (n === 0) return false;
		let inside = 0;
		for (let i = 0; i < p.length; i += 3) if (pointInPolygon(p[i], p[i + 1], poly)) inside++;
		return inside * 2 >= n;
	});
}

export interface Bounds {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Box around strokes, including half of their line width. */
export function selectionBounds(strokes: readonly Stroke[]): Bounds | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const s of strokes) {
		const b = strokeBounds(s);
		const pad = s.rects || s.box ? 0 : s.width;
		minX = Math.min(minX, b.minX - pad);
		minY = Math.min(minY, b.minY - pad);
		maxX = Math.max(maxX, b.maxX + pad);
		maxY = Math.max(maxY, b.maxY + pad);
	}
	if (!Number.isFinite(minX)) return null;
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Move by (dx, dy) and scale by `scale` around (ox, oy). */
export interface Transform {
	dx: number;
	dy: number;
	scale: number;
	ox: number;
	oy: number;
}

export const IDENTITY: Transform = { dx: 0, dy: 0, scale: 1, ox: 0, oy: 0 };

export function isIdentity(t: Transform): boolean {
	return t.dx === 0 && t.dy === 0 && t.scale === 1;
}

function tx(t: Transform, x: number): number {
	return t.ox + (x - t.ox) * t.scale + t.dx;
}

function ty(t: Transform, y: number): number {
	return t.oy + (y - t.oy) * t.scale + t.dy;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** A moved/resized copy of a stroke (same id). Line widths scale too. */
export function transformStroke(s: Stroke, t: Transform): Stroke {
	const out: Stroke = { ...s };
	if (s.points.length) {
		const p = s.points.slice();
		for (let i = 0; i < p.length; i += 3) {
			p[i] = round2(tx(t, p[i]));
			p[i + 1] = round2(ty(t, p[i + 1]));
		}
		out.points = p;
		out.width = Math.round(s.width * t.scale * 1000) / 1000;
	}
	if (s.rects) {
		const r = s.rects.slice();
		for (let i = 0; i + 3 < r.length; i += 4) {
			r[i] = round2(tx(t, r[i]));
			r[i + 1] = round2(ty(t, r[i + 1]));
			r[i + 2] = round2(r[i + 2] * t.scale);
			r[i + 3] = round2(r[i + 3] * t.scale);
		}
		out.rects = r;
	}
	if (s.box) {
		const [x, y, w, h] = s.box;
		out.box = [round2(tx(t, x)), round2(ty(t, y)), round2(w * t.scale), round2(h * t.scale)];
		if (s.fontSize) out.fontSize = Math.round(s.fontSize * t.scale * 100) / 100;
	}
	return out;
}

/** Scale factor for dragging the bottom-right corner of `b` by (dx, dy), keeping proportions. */
export function cornerScale(b: Bounds, dx: number, dy: number, min = 0.1, max = 10): number {
	const diag = Math.hypot(b.w, b.h);
	if (diag === 0) return 1;
	// Project the drag on the box diagonal.
	const along = (dx * b.w + dy * b.h) / diag;
	return Math.min(max, Math.max(min, (diag + along) / diag));
}

/** Copies of strokes with new ids and creation times, shifted by (dx, dy) (for paste and duplicate). */
export function cloneStrokes(strokes: readonly Stroke[], dx: number, dy: number, now: number = Date.now()): Stroke[] {
	return strokes.map((s, i) => {
		const moved = transformStroke(s, { dx, dy, scale: 1, ox: 0, oy: 0 });
		const copy: Stroke = { ...moved, id: newStrokeId(now), createdAt: now + i };
		delete copy.updatedAt;
		return copy;
	});
}

/** Strokes copied with the lasso, shared by every canvas and PDF in this window. */
let clipboard: Stroke[] = [];

export function setInkClipboard(strokes: readonly Stroke[]): void {
	const b = selectionBounds(strokes);
	// Stored relative to their top-left corner, so they can be pasted anywhere.
	clipboard = b ? strokes.map((s) => transformStroke(s, { dx: -b.x, dy: -b.y, scale: 1, ox: 0, oy: 0 })) : [];
}

export function inkClipboard(): readonly Stroke[] {
	return clipboard;
}
