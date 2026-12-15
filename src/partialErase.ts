/**
 * Partial ("pixel") eraser: removes only the part of a stroke the eraser
 * passes over and keeps the rest as separate strokes. Pure module, unit tested.
 */

import { distanceToSegment, rectsHit, widthAtPressure } from "./geometry";
import { newStrokeId, Stroke } from "./model";

/** Stroke points (x, y, pressure triples) resampled so neighbours are at most `step` apart. */
export function resample(points: readonly number[], step: number): number[] {
	if (points.length <= 3) return points.slice();
	const out: number[] = [points[0], points[1], points[2]];
	for (let i = 3; i + 2 < points.length; i += 3) {
		const [ax, ay, ap] = [points[i - 3], points[i - 2], points[i - 1]];
		const [bx, by, bp] = [points[i], points[i + 1], points[i + 2]];
		const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
		for (let k = 1; k <= n; k++) {
			const t = k / n;
			out.push(ax + (bx - ax) * t, ay + (by - ay) * t, ap + (bp - ap) * t);
		}
	}
	return out;
}

const round = (v: number, d: number) => Math.round(v * d) / d;

/**
 * Erases the part of `s` within `radius` of the eraser's path segment
 * (x0, y0)-(x1, y1). Returns null when the stroke is untouched, [] when it is
 * erased completely, or the remaining pieces (new ids, same look and order).
 * Text marks are all-or-nothing.
 */
export function eraseFromStroke(
	s: Stroke,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	radius: number,
	makeId: () => string = () => newStrokeId(),
): Stroke[] | null {
	const area = s.box ?? s.rects;
	if (area) {
		// Marks, text boxes and images are erased as a whole.
		const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(1, radius / 2)));
		for (let i = 0; i <= steps; i++) {
			const t = i / steps;
			if (rectsHit(area, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius)) return [];
		}
		return null;
	}
	const pts = resample(s.points, Math.max(0.5, radius / 3));
	const keep: boolean[] = [];
	let removed = 0;
	for (let i = 0; i + 2 < pts.length; i += 3) {
		const reach = radius + widthAtPressure(s.width, pts[i + 2]) / 2;
		const hit = distanceToSegment(pts[i], pts[i + 1], x0, y0, x1, y1) <= reach;
		keep.push(!hit);
		if (hit) removed++;
	}
	if (removed === 0) return null;
	const pieces: Stroke[] = [];
	let run: number[] = [];
	const flush = () => {
		// A lone leftover point would show as a dot; keep only real pieces of line.
		if (run.length >= 6) {
			const piece: Stroke = {
				...s,
				id: makeId(),
				points: run.map((v, i) => (i % 3 === 2 ? round(v, 1000) : round(v, 100))),
			};
			delete piece.updatedAt;
			pieces.push(piece);
		}
		run = [];
	};
	for (let k = 0; k < keep.length; k++) {
		if (keep[k]) run.push(pts[3 * k], pts[3 * k + 1], pts[3 * k + 2]);
		else flush();
	}
	flush();
	return pieces;
}
