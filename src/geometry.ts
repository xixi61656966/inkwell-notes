/** Pure geometry helpers for strokes (no DOM). */

import type { Stroke } from "./model";

/** Width of the line at a given pressure. Pressure 0.5 gives the base width. */
export function widthAtPressure(base: number, pressure: number): number {
	const p = Math.min(1, Math.max(0, pressure));
	return base * (0.3 + 1.4 * p);
}

/**
 * Pen types. "gel" (or none) is the original pressure pen.
 * - fountain: an italic nib held at 45°: thin along the nib, broad across it.
 * - ballpoint: nearly even width.
 * - pencil: thinner, drawn with a grain (see rendering).
 * - brush: very pressure sensitive, from hairline to broad.
 */
export type PenType = "gel" | "fountain" | "ballpoint" | "pencil" | "brush";

export const PEN_TYPES: readonly PenType[] = ["gel", "fountain", "ballpoint", "pencil", "brush"];

export function isPenType(value: unknown): value is PenType {
	return typeof value === "string" && (PEN_TYPES as readonly string[]).includes(value);
}

/** Line width for a pen at a pressure, moving in direction `angle` (radians, screen coordinates). */
export function penWidth(pen: PenType | undefined, base: number, pressure: number, angle: number): number {
	const p = Math.min(1, Math.max(0, pressure));
	switch (pen) {
		case "fountain": {
			// Broadest when moving perpendicular to the nib (which points to the upper right).
			const across = Math.abs(Math.sin(angle + Math.PI / 4));
			return widthAtPressure(base, p) * (0.45 + 0.85 * across);
		}
		case "ballpoint":
			return base * (0.85 + 0.3 * p);
		case "pencil":
			return base * (0.55 + 0.6 * p);
		case "brush":
			return base * (0.12 + 2.6 * p ** 1.4);
		default:
			return widthAtPressure(base, p);
	}
}

/** Pointer Events report pressure 0.5 for pressed mice and 0 for some pens on the first event. */
export function normalizePressure(pointerType: string, pressure: number): number {
	if (pointerType !== "pen") return 0.5;
	if (!Number.isFinite(pressure) || pressure <= 0) return 0.1;
	return Math.min(1, pressure);
}

/** Simulated pressure a mouse or finger stroke starts with: a thin entry. */
export const SIM_START_PRESSURE = 0.22;

/**
 * Pressure for pointers that report none (mouse, finger), from writing speed:
 * slow movement lays down more ink, fast movement less — like a real pen.
 * `dist` is in canvas units, `dtMs` the time since the previous point.
 */
export function speedPressure(prev: number, dist: number, dtMs: number): number {
	const speed = dist / Math.max(1, dtMs); // canvas units per ms
	const target = Math.min(0.78, Math.max(0.28, 0.78 - 0.22 * speed));
	// Ease towards the target so the width changes smoothly.
	return prev + (target - prev) * 0.25;
}

/**
 * Thins the last part of a stroke (its last `length` canvas units) to a point,
 * so strokes without real pressure end like a lifted pen instead of bluntly.
 */
export function taperEnd(points: readonly number[], length: number): number[] {
	const out = points.slice();
	const n = out.length / 3;
	if (n < 3 || length <= 0) return out;
	let along = 0;
	for (let i = n - 1; i >= 0; i--) {
		if (i < n - 1) along += Math.hypot(out[3 * i] - out[3 * (i + 1)], out[3 * i + 1] - out[3 * (i + 1) + 1]);
		if (along >= length) break;
		const t = along / length; // 0 at the very end, 1 where the taper starts
		const ease = t * t * (3 - 2 * t);
		out[3 * i + 2] = out[3 * i + 2] * (0.15 + 0.85 * ease);
	}
	return out;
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
	const r = stroke.box ? [...(stroke.rects ?? []), ...stroke.box] : (stroke.rects ?? []);
	for (let i = 0; i + 3 < r.length; i += 4) {
		minX = Math.min(minX, r[i]);
		minY = Math.min(minY, r[i + 1]);
		maxX = Math.max(maxX, r[i] + r[i + 2]);
		maxY = Math.max(maxY, r[i + 1] + r[i + 3]);
	}
	return { minX, minY, maxX, maxY };
}

/** Whether a circle of `radius` at (x, y) touches one of a text highlight's rectangles. */
export function rectsHit(rects: readonly number[], x: number, y: number, radius: number): boolean {
	for (let i = 0; i + 3 < rects.length; i += 4) {
		const dx = Math.max(rects[i] - x, 0, x - (rects[i] + rects[i + 2]));
		const dy = Math.max(rects[i + 1] - y, 0, y - (rects[i + 1] + rects[i + 3]));
		if (Math.hypot(dx, dy) <= radius) return true;
	}
	return false;
}

/** Whether a circle of `radius` at (x, y) touches the stroke's drawn line (or highlight). */
export function strokeHit(stroke: Stroke, x: number, y: number, radius: number): boolean {
	if (stroke.box) return rectsHit(stroke.box, x, y, radius);
	if (stroke.rects) return rectsHit(stroke.rects, x, y, radius);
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

export interface InkPoint {
	x: number;
	y: number;
	p: number;
}

/**
 * Low-pass filter applied to each new input point. Mice and some digitizers
 * report whole-pixel positions, which turn a slanted line into a staircase;
 * pulling each point part of the way from the previous one smooths that out.
 * `streamline` 0 = raw input, closer to 1 = smoother but lags more.
 */
export function smoothInput(prev: InkPoint | null, raw: InkPoint, streamline = 0.55): InkPoint {
	if (!prev) return { ...raw };
	const k = 1 - Math.min(0.95, Math.max(0, streamline));
	return {
		x: prev.x + (raw.x - prev.x) * k,
		y: prev.y + (raw.y - prev.y) * k,
		p: prev.p + (raw.p - prev.p) * 0.5,
	};
}

/**
 * Polygon (flat x, y list) enclosing a stroke drawn with pressure-dependent
 * width, including round caps. Filling it gives a smooth variable-width line.
 */
export function strokeOutline(
	points: readonly number[],
	baseWidth: number,
	capSegments = 8,
	pen?: PenType,
): number[] {
	// Centers, skipping points that sit on top of the previous one.
	const cx: number[] = [];
	const cy: number[] = [];
	const pr: number[] = [];
	for (let i = 0; i + 2 < points.length; i += 3) {
		const x = points[i];
		const y = points[i + 1];
		const n = cx.length;
		if (n > 0 && Math.hypot(x - cx[n - 1], y - cy[n - 1]) < 0.05) continue;
		cx.push(x);
		cy.push(y);
		pr.push(points[i + 2]);
	}
	const n = cx.length;
	if (n === 0) return [];
	if (n === 1) {
		const out: number[] = [];
		const steps = capSegments * 2;
		const r0 = penWidth(pen, baseWidth, pr[0], Math.PI / 2) / 2;
		for (let k = 0; k < steps; k++) {
			const a = (k / steps) * Math.PI * 2;
			out.push(cx[0] + Math.cos(a) * r0, cy[0] + Math.sin(a) * r0);
		}
		return out;
	}

	// Direction at each point, from its neighbours.
	const angle: number[] = [];
	for (let i = 0; i < n; i++) {
		const a = Math.max(0, i - 1);
		const b = Math.min(n - 1, i + 1);
		angle.push(Math.atan2(cy[b] - cy[a], cx[b] - cx[a]));
	}
	const r = pr.map((p, i) => penWidth(pen, baseWidth, p, angle[i]) / 2);

	const left: number[] = [];
	const right: number[] = [];
	for (let i = 0; i < n; i++) {
		const nx = -Math.sin(angle[i]);
		const ny = Math.cos(angle[i]);
		left.push(cx[i] + nx * r[i], cy[i] + ny * r[i]);
		right.push(cx[i] - nx * r[i], cy[i] - ny * r[i]);
	}

	const out: number[] = [...left];
	// End cap: half circle from the left side, around the tip, to the right side.
	const ae = angle[n - 1];
	for (let k = 1; k < capSegments; k++) {
		const a = ae + Math.PI / 2 - (k / capSegments) * Math.PI;
		out.push(cx[n - 1] + Math.cos(a) * r[n - 1], cy[n - 1] + Math.sin(a) * r[n - 1]);
	}
	for (let i = n - 1; i >= 0; i--) out.push(right[2 * i], right[2 * i + 1]);
	// Start cap: from the right side, around the back, to the left side.
	const as = angle[0];
	for (let k = 1; k < capSegments; k++) {
		const a = as - Math.PI / 2 - (k / capSegments) * Math.PI;
		out.push(cx[0] + Math.cos(a) * r[0], cy[0] + Math.sin(a) * r[0]);
	}
	return out;
}

/** Lowest y that any stroke reaches; used to stop the canvas shrinking over ink. */
export function contentBottom(strokes: readonly Stroke[]): number {
	let bottom = 0;
	for (const s of strokes) bottom = Math.max(bottom, strokeBounds(s).maxY + s.width);
	return bottom;
}
