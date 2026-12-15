/** Text marks on PDFs (highlights, underlines, ... with notes). Pure module, unit tested. */

import { MarkStyle, Stroke } from "./model";
import { PdfInkDoc } from "./pdfModel";

/**
 * Annotation colors offered first for text marks: honey gold, mist blue,
 * dusty rose, terracotta and sage. Soft enough to highlight under text,
 * deep enough for underlines and boxes.
 */
export const MARK_COLORS: readonly string[] = ["#e2b04a", "#6f9bd1", "#d6849c", "#c8644f", "#7fae8a"];
export const DEFAULT_MARK_COLOR = MARK_COLORS[0];
export const DEFAULT_MARK_STYLE: MarkStyle = "highlight";

/** See-through fill used by the highlight and comment styles. */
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

/** First line of a text, cut to `max` characters with an ellipsis. */
export function excerpt(text: string, max: number): string {
	const one = text.replace(/\s+/g, " ").trim();
	return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}
