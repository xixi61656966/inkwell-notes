/**
 * Reads PDF annotation files written by the earlier "Unified Handwriting"
 * plugin and turns them into Inkwell strokes and marks. Pure module, unit
 * tested; the files themselves are only read, never changed.
 *
 * Format, as found in those files: one JSON per PDF (`surface: "pdf"`,
 * `coordSpace: "page-css@1"`) with
 *  - `strokes`: `{ id, tool: "pen" | "highlighter", color, width, page, penKind?, pts }`,
 *    `pts` flat as x, y, pressure, time; x/y in PDF points from the page's top left
 *    (the same space Inkwell uses);
 *  - `unifiedPdfMarkup`: `{ id, kind: "highlight" | "note", page, rects, color,
 *    style, quote, text (the note), sideNote }`, rects as fractions of the page.
 */

import { isPenType, PenType } from "./geometry";
import { compareStrokes, MARK_STYLES, MarkStyle, Stroke } from "./model";
import { isHexColor } from "./palette";
import { HIGHLIGHTER_OPACITY } from "./tools";

export interface LegacyFile {
	/** Vault paths the PDF has had; the first one that still exists is used. */
	pdfPaths: string[];
	strokes: LegacyStroke[];
	marks: LegacyMark[];
	/** Text boxes, shapes, images and other placed objects (not imported). */
	objects: number;
}

interface LegacyStroke {
	id: string;
	tool: string;
	color: string;
	width: number;
	page: number;
	createdAt: number;
	penKind?: string;
	pts: number[];
}

interface LegacyMark {
	id: string;
	kind: string;
	page: number;
	rects: { x: number; y: number; width: number; height: number }[];
	color: string;
	style?: string;
	quote?: string;
	text?: string;
	sideNote?: string;
	createdAt: number;
}

/** Sync conflict copies ("….conflict-<time>.json") hold older versions; they are skipped. */
export function isConflictCopy(path: string): boolean {
	return /\.conflict-\d+\.json$/i.test(path);
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Parses one old annotation file, or returns null if it is something else. */
export function parseLegacyFile(text: string): LegacyFile | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof raw !== "object" || raw === null) return null;
	const d = raw as Record<string, unknown>;
	if (d.surface !== "pdf" || !Array.isArray(d.pdfPaths)) return null;
	if (d.coordSpace !== undefined && d.coordSpace !== "page-css@1") return null;
	const pdfPaths = d.pdfPaths.filter((p): p is string => typeof p === "string" && p.length > 0);
	if (!pdfPaths.length) return null;

	const strokes: LegacyStroke[] = [];
	for (const s of Array.isArray(d.strokes) ? d.strokes : []) {
		if (typeof s !== "object" || s === null) continue;
		const o = s as Record<string, unknown>;
		if (typeof o.id !== "string" || !num(o.page) || !num(o.width) || !Array.isArray(o.pts)) continue;
		strokes.push({
			id: o.id,
			tool: typeof o.tool === "string" ? o.tool : "pen",
			color: typeof o.color === "string" ? o.color : "#000000",
			width: o.width,
			page: o.page,
			createdAt: num(o.createdAt) ? o.createdAt : 0,
			penKind: typeof o.penKind === "string" ? o.penKind : undefined,
			pts: o.pts.filter(num),
		});
	}

	const marks: LegacyMark[] = [];
	for (const m of Array.isArray(d.unifiedPdfMarkup) ? d.unifiedPdfMarkup : []) {
		if (typeof m !== "object" || m === null) continue;
		const o = m as Record<string, unknown>;
		if (typeof o.id !== "string" || !num(o.page) || !Array.isArray(o.rects)) continue;
		const rects = o.rects.filter(
			(r): r is LegacyMark["rects"][number] =>
				typeof r === "object" &&
				r !== null &&
				num((r as Record<string, unknown>).x) &&
				num((r as Record<string, unknown>).y) &&
				num((r as Record<string, unknown>).width) &&
				num((r as Record<string, unknown>).height),
		);
		const str = (v: unknown) => (typeof v === "string" ? v : undefined);
		marks.push({
			id: o.id,
			kind: str(o.kind) ?? "highlight",
			page: o.page,
			rects,
			color: str(o.color) ?? "#ffb300",
			style: str(o.style),
			quote: str(o.quote),
			text: str(o.text),
			sideNote: str(o.sideNote),
			createdAt: num(o.createdAt) ? o.createdAt : 0,
		});
	}
	const objects = Array.isArray(d.unifiedPdfObjects) ? d.unifiedPdfObjects.length : 0;
	return { pdfPaths, strokes, marks, objects };
}

function color(c: string): string {
	const lower = c.toLowerCase();
	return isHexColor(lower) ? lower : "auto";
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** An old pen or highlighter stroke as an Inkwell stroke (same id), or null if it has no points. */
export function convertStroke(s: LegacyStroke): Stroke | null {
	const points: number[] = [];
	for (let i = 0; i + 2 < s.pts.length; i += 4) {
		const p = Math.min(1, Math.max(0, s.pts[i + 2]));
		points.push(round2(s.pts[i]), round2(s.pts[i + 1]), Math.round(p * 1000) / 1000);
	}
	if (!points.length || !(s.width > 0)) return null;
	const out: Stroke = { id: s.id, color: color(s.color), width: s.width, points, createdAt: s.createdAt };
	if (s.tool === "highlighter") out.opacity = HIGHLIGHTER_OPACITY;
	else if (s.penKind && s.penKind !== "gel" && isPenType(s.penKind)) out.pen = s.penKind as PenType;
	return out;
}

/** Converts an old text mark; `size` is the page's size in points. Only highlights and notes are marks. */
export function convertMark(m: LegacyMark, size: { width: number; height: number }): Stroke | null {
	if (m.kind !== "highlight" && m.kind !== "note") return null;
	const rects: number[] = [];
	for (const r of m.rects) {
		if (!(r.width > 0 && r.height > 0)) continue;
		rects.push(round2(r.x * size.width), round2(r.y * size.height), round2(r.width * size.width), round2(r.height * size.height));
	}
	if (!rects.length) return null;
	const style: MarkStyle =
		m.kind === "note" ? "comment" : (MARK_STYLES as readonly string[]).includes(m.style ?? "") ? (m.style as MarkStyle) : "highlight";
	const out: Stroke = { id: m.id, color: color(m.color), width: 0, points: [], createdAt: m.createdAt, rects };
	if (style !== "highlight") out.style = style;
	const quote = (m.quote ?? "").trim();
	if (quote) out.text = quote;
	if (m.text?.trim()) out.note = m.text;
	if (m.sideNote?.trim()) out.sideNote = m.sideNote;
	return out;
}

/** Strokes and marks of several old files (of one PDF), by page, without duplicates. */
export interface Converted {
	pages: Map<number, Stroke[]>;
	strokes: number;
	marks: number;
	/** Placed objects and marks of other kinds that were left out. */
	skipped: number;
}

/**
 * Converts the old files of one PDF. `pageSize` gives a page's size in points
 * (needed for marks); pages it does not know are skipped for marks.
 */
export function convertLegacyFiles(
	files: readonly LegacyFile[],
	pageSize: (page: number) => { width: number; height: number } | null,
): Converted {
	const byId = new Map<string, { page: number; stroke: Stroke }>();
	let skipped = 0;
	for (const f of files) {
		skipped += f.objects;
		for (const s of f.strokes) {
			const c = convertStroke(s);
			if (c && Number.isInteger(s.page) && s.page >= 1) byId.set(c.id, { page: s.page, stroke: c });
		}
		for (const m of f.marks) {
			const size = pageSize(m.page);
			const c = size ? convertMark(m, size) : null;
			if (c && Number.isInteger(m.page) && m.page >= 1) byId.set(c.id, { page: m.page, stroke: c });
			else skipped++;
		}
	}
	const pages = new Map<number, Stroke[]>();
	let strokes = 0;
	let marks = 0;
	for (const { page, stroke } of byId.values()) {
		if (!pages.has(page)) pages.set(page, []);
		pages.get(page)?.push(stroke);
		if (stroke.rects) marks++;
		else strokes++;
	}
	for (const list of pages.values()) list.sort(compareStrokes);
	return { pages, strokes, marks, skipped };
}
