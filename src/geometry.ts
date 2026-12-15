/** Pure geometry helpers for strokes (no DOM). */

import type { Stroke } from "./model";

/** Width of the line at a given pressure. Pressure 0.5 gives the base width. */
export function widthAtPressure(base: number, pressure: number): number {
	const p = Math.min(1, Math.max(0, pressure));
	return base * (0.3 + 1.4 * p);
}

/** Pointer Events report pressure 0.5 for pressed mice and 0 for some pens on the first event. */
export function normalizePressure(pointerType: string, pressure: number): number {
	if (pointerType !== "pen") return 0.5;
	if (!Number.isFinite(pressure) || pressure <= 0) return 0.1;
	return Math.min(1, pressure);
}

export function distanceToSegment(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
): number {
	const dx = bx - ax;
	const dy = by - ay;
	const len2 = dx * dx + dy * dy;
	let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
	t = Math.max(0, Math.min(1, t));
	const cx = ax + t * dx;
	const cy = ay + t * dy;
	return Math.hypot(px - cx, py - cy);
}

export interface Box {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export function strokeBounds(stroke: Stroke): Box {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const p = stroke.points;
	for (let i = 0; i < p.length; i += 3) {
		if (p[i] < minX) minX = p[i];
		if (p[i] > maxX) maxX = p[i];
		if (p[i + 1] < minY) minY = p[i + 1];
		if (p[i + 1] > maxY) maxY = p[i + 1];
	}
	return { minX, minY, maxX, maxY };
}

/** Whether a circle of `radius` at (x, y) touches the stroke's drawn line. */
export function strokeHit(stroke: Stroke, x: number, y: number, radius: number): boolean {
	const p = stroke.points;
	if (p.length === 0) return false;
	const reach = radius + widthAtPressure(stroke.width, 1) / 2;
	const b = strokeBounds(stroke);
	if (x < b.minX - reach || x > b.maxX + reach || y < b.minY - reach || y > b.maxY + reach) return false;
	if (p.length === 3) return Math.hypot(x - p[0], y - p[1]) <= reach;
	for (let i = 0; i + 5 < p.length; i += 3) {
		const r = radius + widthAtPressure(stroke.width, Math.max(p[i + 2], p[i + 5])) / 2;
		if (distanceToSegment(x, y, p[i], p[i + 1], p[i + 3], p[i + 4]) <= r) return true;
	}
	return false;
}

/** Ids of strokes touched by an eraser moving along the segment (x0,y0)-(x1,y1). */
export function strokesHitAlong(
	strokes: readonly Stroke[],
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	radius: number,
): string[] {
	const hits: string[] = [];
	const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(1, radius / 2)));
	for (const s of strokes) {
		for (let i = 0; i <= steps; i++) {
			const t = i / steps;
			if (strokeHit(s, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius)) {
				hits.push(s.id);
				break;
			}
		}
	}
	return hits;
}

/** Lowest y that any stroke reaches; used to stop the canvas shrinking over ink. */
export function contentBottom(strokes: readonly Stroke[]): number {
	let bottom = 0;
	for (const s of strokes) bottom = Math.max(bottom, strokeBounds(s).maxY + s.width);
	return bottom;
}
