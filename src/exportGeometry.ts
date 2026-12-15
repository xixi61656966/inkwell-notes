/**
 * Geometry for exporting ink into a PDF. Pure module, unit tested.
 *
 * Ink is stored in "view" coordinates (origin top-left, y down; PDF points for
 * PDF pages, 1000-wide units for canvases). `ToPdf` converts a view point to
 * PDF user space (origin bottom-left, y up). pdf-lib's drawSvgPath draws an SVG
 * path with y pointing down from its origin, so paths are emitted as (x, -y)
 * and drawn at origin (0, 0).
 */

import { strokeOutline } from "./geometry";
import type { Stroke } from "./model";

export type ToPdf = (x: number, y: number) => [number, number];

const fmt = (v: number) => (Math.round(v * 100) / 100).toString();

/** SVG path (in pdf-lib's flipped space) through a closed polygon, smoothed like on screen. */
export function smoothPolygonPath(outline: readonly number[], toPdf: ToPdf): string {
	const m = outline.length / 2;
	if (m < 3) return "";
	const pts: [number, number][] = [];
	for (let i = 0; i < m; i++) {
		const [x, y] = toPdf(outline[2 * i], outline[2 * i + 1]);
		pts.push([x, -y]);
	}
	const mid = (a: [number, number], b: [number, number]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	const start = mid(pts[m - 1], pts[0]);
	let d = `M ${fmt(start[0])} ${fmt(start[1])}`;
	for (let i = 0; i < m; i++) {
		const p = pts[i];
		const q = mid(p, pts[(i + 1) % m]);
		d += ` Q ${fmt(p[0])} ${fmt(p[1])} ${fmt(q[0])} ${fmt(q[1])}`;
	}
	return `${d} Z`;
}

/** The filled outline of a freehand stroke, as an SVG path for pdf-lib. */
export function strokePath(s: Stroke, toPdf: ToPdf): string {
	return smoothPolygonPath(strokeOutline(s.points, s.width, 8, s.pen), toPdf);
}

/** Straight-edged polygon (view coordinates) as an SVG path for pdf-lib. */
export function polygonPath(corners: readonly [number, number][], toPdf: ToPdf): string {
	if (corners.length < 3) return "";
	return (
		corners
			.map(([x, y], i) => {
				const [px, py] = toPdf(x, y);
				return `${i === 0 ? "M" : "L"} ${fmt(px)} ${fmt(-py)}`;
			})
			.join(" ") + " Z"
	);
}

/** Corners of a view-space rectangle, clockwise from top-left. */
export function rectCorners(x: number, y: number, w: number, h: number): [number, number][] {
	return [
		[x, y],
		[x + w, y],
		[x + w, y + h],
		[x, y + h],
	];
}

/** #rrggbb (or "auto": near-black, for paper) to 0..1 RGB. */
export function hexToRgb(hex: string): [number, number, number] {
	const h = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : "#1e1e1e";
	const n = Number.parseInt(h.slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export interface ViewBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * The part of the writable area that must be visible for all ink to show:
 * the page itself, grown to cover ink outside it but never beyond `area`.
 * Returns null when everything is on the page.
 */
export function boxForInk(pageW: number, pageH: number, ink: ViewBox | null, area: ViewBox): ViewBox | null {
	if (!ink) return null;
	const minX = Math.max(area.x, Math.min(0, ink.x));
	const minY = Math.max(area.y, Math.min(0, ink.y));
	const maxX = Math.min(area.x + area.w, Math.max(pageW, ink.x + ink.w));
	const maxY = Math.min(area.y + area.h, Math.max(pageH, ink.y + ink.h));
	if (minX >= 0 && minY >= 0 && maxX <= pageW && maxY <= pageH) return null;
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Bounding box in PDF space of a view-space box (handles rotated pages). */
export function pdfBoxOf(box: ViewBox, toPdf: ToPdf): { x: number; y: number; w: number; h: number } {
	const pts = rectCorners(box.x, box.y, box.w, box.h).map(([x, y]) => toPdf(x, y));
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A file name that does not clash: "name.ext", "name 2.ext", ... */
export function uniqueName(base: string, ext: string, exists: (name: string) => boolean): string {
	for (let n = 1; ; n++) {
		const name = n === 1 ? `${base}.${ext}` : `${base} ${n}.${ext}`;
		if (!exists(name)) return name;
	}
}
