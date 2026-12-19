/** Text marks on PDFs (highlights, underlines, ... with notes). Pure module, unit tested. */

import { MarkStyle, Stroke } from "./model";
import { PdfInkDoc } from "./pdfModel";

/** Annotation colors offered first for text marks: amber, blue, pink and red. */
export const MARK_COLORS: readonly string[] = ["#ffb300", "#1a5cff", "#ff2e7e", "#e50914"];
export const DEFAULT_MARK_COLOR = MARK_COLORS[0];
export const DEFAULT_MARK_STYLE: MarkStyle = "highlight";

/**
 * Fill strength of a mark. Over a PDF page the ink is multiplied with the
 * page: paper takes the full color and printed text stays black, like a real
 * highlighter, so highlights use the pure color. Where nothing is multiplied
 * (dark themed pages) the lighter MARK_FILL_OPACITY keeps text readable.
 */
export function markFillOpacity(style: MarkStyle, multiply: boolean): number {
	if (!multiply) return MARK_FILL_OPACITY[style];
	if (style === "highlight") return 1;
	if (style === "comment") return 0.22;
	return MARK_FILL_OPACITY[style];
}

/** See-through fill used by the highlight and comment styles where nothing is multiplied. */
export const MARK_FILL_OPACITY: Record<MarkStyle, number> = {
	highlight: 0.35,
	comment: 0.18,
	underline: 1,
	dashed: 1,
	dotted: 1,
	strike: 1,
	box: 1,
};

export function isMark(s: Stroke): boolean {
	return s.rects !== undefined;
}

export function markStyleOf(s: Stroke): MarkStyle {
	return s.style ?? "highlight";
}

export interface MarkEntry {
	page: number;
	mark: Stroke;
}

/** Every text mark in the document, in reading order (page, then top to bottom). */
export function listMarks(doc: PdfInkDoc): MarkEntry[] {
	const out: MarkEntry[] = [];
	for (const key of Object.keys(doc.pages)) {
		const page = Number(key);
		if (!Number.isInteger(page) || page < 1) continue;
		for (const s of doc.pages[key].strokes) if (isMark(s)) out.push({ page, mark: s });
	}
	return out.sort(
		(a, b) =>
			a.page - b.page ||
			(a.mark.rects?.[1] ?? 0) - (b.mark.rects?.[1] ?? 0) ||
			(a.mark.rects?.[0] ?? 0) - (b.mark.rects?.[0] ?? 0) ||
			a.mark.createdAt - b.mark.createdAt,
	);
}

/**
 * Filters marks by a search query. Matches the quoted text, both notes, the
 * page ("3", "p.3", "p3") and the style's display name.
 */
export function filterMarks(
	entries: readonly MarkEntry[],
	query: string,
	styleName: (style: MarkStyle) => string,
): MarkEntry[] {
	const needle = query.trim().toLocaleLowerCase();
	if (!needle) return [...entries];
	return entries.filter(({ page, mark }) => {
		const style = markStyleOf(mark);
		const fields = [
			mark.text ?? "",
			mark.note ?? "",
			mark.sideNote ?? "",
			String(page),
			`p.${page}`,
			`p${page}`,
			style,
			styleName(style),
		];
		return fields.some((f) => f.toLocaleLowerCase().includes(needle));
	});
}

export function hasNote(s: Stroke): boolean {
	return Boolean(s.note || s.sideNote);
}

/** Top and bottom (logical units) of a mark's lines; null for strokes that are not marks. */
export function markSpan(s: Stroke): { top: number; bottom: number } | null {
	const r = s.rects;
	if (!r || r.length < 4) return null;
	let top = Infinity;
	let bottom = -Infinity;
	for (let i = 0; i + 3 < r.length; i += 4) {
		top = Math.min(top, r[i + 1]);
		bottom = Math.max(bottom, r[i + 1] + r[i + 3]);
	}
	return { top, bottom };
}

/** Horizontal middle (logical units) of a mark's rectangles; null for strokes that are not marks. */
export function markCenterX(s: Stroke): number | null {
	const r = s.rects;
	if (!r || r.length < 4) return null;
	let left = Infinity;
	let right = -Infinity;
	for (let i = 0; i + 3 < r.length; i += 4) {
		left = Math.min(left, r[i]);
		right = Math.max(right, r[i] + r[i + 2]);
	}
	return (left + right) / 2;
}

/**
 * Lanes for tabs at the page side: tabs whose vertical spans overlap (marks on
 * the same lines) go side by side. Returns a lane index (0 = at the page) per span.
 */
export function tabLanes(spans: readonly { top: number; bottom: number }[], gap = 2): number[] {
	const order = spans.map((_, i) => i).sort((a, b) => spans[a].top - spans[b].top);
	const laneEnds: number[] = [];
	const lanes: number[] = new Array(spans.length).fill(0);
	for (const i of order) {
		let lane = laneEnds.findIndex((end) => end + gap <= spans[i].top);
		if (lane < 0) lane = laneEnds.length;
		laneEnds[lane] = spans[i].bottom;
		lanes[i] = lane;
	}
	return lanes;
}

/** Narrowest side card (CSS px) worth showing, and the widest. */
export const SIDE_CARD_MIN_WIDTH = 110;
export const SIDE_CARD_MAX_WIDTH = 280;

/**
 * Rough height (CSS px) of a mark's side card at `width`: wide (CJK)
 * characters count about 13 px, others about 7 px; lines are 18 px.
 * Used to tell whether a card would be too long to show beside the page.
 * Mirrors the card's CSS: 11 px padding above and below, 8 px gaps,
 * an 18 px header, the quote (at most 4 lines, padded and with an icon), and
 * a 16 px label above each note.
 */
export function estimateCardHeight(s: Stroke, width: number): number {
	const inner = Math.max(40, width - 26);
	const lines = (text: string, room: number) => {
		let n = 0;
		for (const para of text.split("\n")) {
			let w = 0;
			for (const ch of para) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? 13 : 7;
			n += Math.max(1, Math.ceil(w / room));
		}
		return n;
	};
	let h = 22 + 18; // padding and border, header
	if (s.text) h += 8 + 14 + Math.min(4, lines(excerpt(s.text, 160), Math.max(30, inner - 40))) * 18;
	for (const text of [s.note ?? "", s.sideNote ?? ""]) {
		if (text) h += 8 + 16 + lines(text, inner) * 18;
	}
	if (!s.note && !s.sideNote) h += 8 + 26; // the "click to add" hint
	return h;
}

/** First line of a text, cut to `max` characters with an ellipsis. */
export function excerpt(text: string, max: number): string {
	const one = text.replace(/\s+/g, " ").trim();
	return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}
