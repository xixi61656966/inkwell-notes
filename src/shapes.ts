/**
 * Shape recognition: turns a hand-drawn line, triangle, rectangle, circle or
 * ellipse into a clean one (used when the pen pauses at the end of a stroke).
 * Pure module, unit tested.
 */

export type ShapeKind = "line" | "triangle" | "rectangle" | "quad" | "circle" | "ellipse";

export interface RecognizedShape {
	kind: ShapeKind;
	/** Flat x, y, pressure triples, ready to replace the stroke's points. */
	points: number[];
}

interface Pt {
	x: number;
	y: number;
}

function toPts(points: readonly number[]): Pt[] {
	const out: Pt[] = [];
	for (let i = 0; i + 2 < points.length; i += 3) out.push({ x: points[i], y: points[i + 1] });
	return out;
}

function pathLength(p: readonly Pt[]): number {
	let L = 0;
	for (let i = 1; i < p.length; i++) L += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
	return L;
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify(p: readonly Pt[], eps: number): Pt[] {
	if (p.length < 3) return [...p];
	let maxD = 0;
	let idx = 0;
	for (let i = 1; i < p.length - 1; i++) {
		const d = distToSegment(p[i], p[0], p[p.length - 1]);
		if (d > maxD) {
			maxD = d;
			idx = i;
		}
	}
	if (maxD <= eps) return [p[0], p[p.length - 1]];
	const left = simplify(p.slice(0, idx + 1), eps);
	const right = simplify(p.slice(idx), eps);
	return [...left.slice(0, -1), ...right];
}

function avgPressure(points: readonly number[]): number {
	let sum = 0;
	let n = 0;
	for (let i = 2; i < points.length; i += 3) {
		sum += points[i];
		n++;
	}
	return n ? sum / n : 0.5;
}

/** Points along a polyline, spaced about `step` apart (so the outline stays smooth). */
function densify(vertices: readonly Pt[], step: number, p: number): number[] {
	const out: number[] = [];
	for (let i = 0; i < vertices.length - 1; i++) {
		const a = vertices[i];
		const b = vertices[i + 1];
		const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
		for (let k = 0; k < n; k++) out.push(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n, p);
	}
	const last = vertices[vertices.length - 1];
	out.push(last.x, last.y, p);
	return out;
}

/** Snaps an angle (radians) to the nearest multiple of 45° when within `tolDeg`. */
export function snapAngle(angle: number, tolDeg = 7): number {
	const step = Math.PI / 4;
	const snapped = Math.round(angle / step) * step;
	return Math.abs(angle - snapped) <= (tolDeg * Math.PI) / 180 ? snapped : angle;
}

/** Mean distance of points to the closed polygon `poly`, relative to `scale`. */
function polygonError(p: readonly Pt[], poly: readonly Pt[], scale: number): number {
	let sum = 0;
	for (const q of p) {
		let best = Infinity;
		for (let i = 0; i < poly.length; i++) best = Math.min(best, distToSegment(q, poly[i], poly[(i + 1) % poly.length]));
		sum += best;
	}
	return sum / p.length / scale;
}

/**
 * Recognizes the shape a stroke was meant to be, or returns null to keep it
 * freehand. `points` are the stroke's x, y, pressure triples.
 */
export function recognizeShape(points: readonly number[]): RecognizedShape | null {
	const p = toPts(points);
	if (p.length < 4) return null;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const q of p) {
		minX = Math.min(minX, q.x);
		minY = Math.min(minY, q.y);
		maxX = Math.max(maxX, q.x);
		maxY = Math.max(maxY, q.y);
	}
	const w = maxX - minX;
	const h = maxY - minY;
	const diag = Math.hypot(w, h);
	const L = pathLength(p);
	if (diag < 8 || L < 12) return null;
	const pressure = avgPressure(points);
	const step = Math.max(2, diag / 40);
	const start = p[0];
	const end = p[p.length - 1];
	const gap = Math.hypot(end.x - start.x, end.y - start.y);

	// A straight line: the ends are almost as far apart as the path is long.
	if (gap / L > 0.93) {
		const angle = snapAngle(Math.atan2(end.y - start.y, end.x - start.x));
		const end2 = { x: start.x + Math.cos(angle) * gap, y: start.y + Math.sin(angle) * gap };
		return { kind: "line", points: densify([start, end2], step, pressure) };
	}

	// Everything else must be (nearly) closed.
	if (gap > Math.max(0.22 * diag, 6)) return null;

	// Polygon with few corners?
	const closed = [...p, start];
	const simple = simplify(closed, 0.09 * diag);
	const corners = simple.slice(0, -1); // the last point repeats the first
	const fits = (poly: Pt[]) => polygonError(p, poly, diag) < 0.035;

	if (corners.length === 3 && fits(corners)) {
		return { kind: "triangle", points: densify([...corners, corners[0]], step, pressure) };
	}
	if (corners.length === 4 && fits(corners)) {
		// Nearly axis-aligned edges: a tidy rectangle from the bounding box.
		const aligned = corners.every((c, i) => {
			const d = corners[(i + 1) % 4];
			const a = Math.abs(Math.atan2(d.y - c.y, d.x - c.x)) % (Math.PI / 2);
			return Math.min(a, Math.PI / 2 - a) < (14 * Math.PI) / 180;
		});
		const poly = aligned
			? [
					{ x: minX, y: minY },
					{ x: maxX, y: minY },
					{ x: maxX, y: maxY },
					{ x: minX, y: maxY },
				]
			: corners;
		return { kind: aligned ? "rectangle" : "quad", points: densify([...poly, poly[0]], step, pressure) };
	}

	// Ellipse around the bounding box?
	const cx = (minX + maxX) / 2;
	const cy = (minY + maxY) / 2;
	const rx = w / 2;
	const ry = h / 2;
	if (rx > 0 && ry > 0) {
		let err = 0;
		for (const q of p) err += Math.abs(Math.hypot((q.x - cx) / rx, (q.y - cy) / ry) - 1);
		err /= p.length;
		if (err < 0.12 && corners.length >= 4) {
			const round = Math.abs(rx - ry) / Math.max(rx, ry) < 0.15;
			const ax = round ? (rx + ry) / 2 : rx;
			const ay = round ? (rx + ry) / 2 : ry;
			const out: number[] = [];
			const n = 72;
			// Start where the user started, so the stroke keeps its direction.
			const a0 = Math.atan2((start.y - cy) / ay, (start.x - cx) / ax);
			const dir = signedArea(p) >= 0 ? 1 : -1;
			for (let i = 0; i <= n; i++) {
				const a = a0 + (dir * (i * 2 * Math.PI)) / n;
				out.push(cx + ax * Math.cos(a), cy + ay * Math.sin(a), pressure);
			}
			return { kind: round ? "circle" : "ellipse", points: out };
		}
	}
	return null;
}

/** Positive for clockwise on screen (y down). */
function signedArea(p: readonly Pt[]): number {
	let a = 0;
	for (let i = 0; i < p.length; i++) {
		const q = p[i];
		const r = p[(i + 1) % p.length];
		a += q.x * r.y - r.x * q.y;
	}
	return a / 2;
}
