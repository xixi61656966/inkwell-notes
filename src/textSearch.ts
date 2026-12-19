/**
 * Finding words in a PDF page's text runs (see textSelect.ts). Matching
 * ignores case, full-width/half-width differences and all whitespace, so a
 * phrase still matches across a line break, also in Chinese text where
 * PDF.js splits lines into separate runs. Pure module, unit tested.
 */

import { Caret, selectBetween, TextBox } from "./textSelect";

export interface TextHit {
	/** First character of the match. */
	start: Caret;
	/** Just after the last character (index may equal the run length). */
	end: Caret;
}

/** One character as compared: NFKC and lower case, when that stays one character. */
function fold(ch: string): string {
	const n = ch.normalize("NFKC").toLowerCase();
	return n.length === 1 ? n : ch.toLowerCase().length === 1 ? ch.toLowerCase() : ch;
}

const SPACE = /\s/;

/** The query as compared: folded, without whitespace. */
export function normalizeQuery(query: string): string {
	let out = "";
	for (const ch of query) if (!SPACE.test(ch)) out += fold(ch);
	return out;
}

/** Every non-overlapping match of `query` in the page's runs, in reading order. */
export function findInBoxes(boxes: readonly TextBox[], query: string): TextHit[] {
	const needle = normalizeQuery(query);
	if (!needle) return [];
	// The page text without whitespace, with each character's run and index.
	let hay = "";
	const item: number[] = [];
	const index: number[] = [];
	boxes.forEach((b, i) => {
		let j = 0;
		for (const ch of b.str) {
			if (!SPACE.test(ch)) {
				const f = fold(ch);
				hay += f;
				for (let k = 0; k < f.length; k++) {
					item.push(i);
					index.push(j);
				}
			}
			j += ch.length;
		}
	});
	const hits: TextHit[] = [];
	for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
		const last = at + needle.length - 1;
		const lastBox = boxes[item[last]];
		// End after the last character (a surrogate pair counts as two code units).
		const lastCh = String.fromCodePoint(lastBox.str.codePointAt(index[last]) ?? 0);
		hits.push({ start: { item: item[at], index: index[at] }, end: { item: item[last], index: index[last] + lastCh.length } });
	}
	return hits;
}

/** The rectangles (page points, merged per line) covering a match. */
export function hitRects(boxes: readonly TextBox[], hit: TextHit): number[] {
	return selectBetween(boxes, hit.start, hit.end).rects;
}

export interface HitContext {
	before: string;
	match: string;
	after: string;
}

/** The match with a little text around it, for a result list (whitespace collapsed). */
export function hitContext(boxes: readonly TextBox[], hit: TextHit, around = 28): HitContext {
	// The page as one string, runs joined like a reader would see them.
	let raw = "";
	const offset: number[] = [];
	boxes.forEach((b, i) => {
		offset[i] = raw.length;
		raw += b.str;
		const next = boxes[i + 1];
		const down = next ? Math.abs(next.y - b.y) : 0;
		// Chinese lines join without a space, except across a paragraph or a heading.
		const cjk = /[\u2e80-\u9fff\uff00-\uffef]$/.test(b.str);
		if (next && (b.eol || down > b.h * 0.5) && (!cjk || down > b.h * 1.9)) raw += " ";
	});
	const s = offset[hit.start.item] + hit.start.index;
	const e = offset[hit.end.item] + hit.end.index;
	const tidy = (t: string) => t.replace(/\s+/g, " ");
	let before = tidy(raw.slice(Math.max(0, s - around), s));
	let after = tidy(raw.slice(e, e + around));
	if (s - around > 0) before = `…${before.trimStart()}`;
	if (e + around < raw.length) after = `${after.trimEnd()}…`;
	return { before, match: tidy(raw.slice(s, e)), after };
}
