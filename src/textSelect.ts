/**
 * Selecting text on a PDF page by dragging, without the browser's own text
 * selection (which a stylus cannot drive reliably on tablets).
 *
 * PDF.js `getTextContent()` gives runs of text with a transform; we turn them
 * into boxes in page points (origin top-left, y down) and select by caret
 * positions between two points. Character positions inside a run are
 * estimated from typical letter widths, fitted to the run's real width.
 * Pure module, unit tested.
 */

/** One run of text in page points (origin top-left, y down). */
export interface TextBox {
	str: string;
	x: number;
	/** Top of the line box. */
	y: number;
	w: number;
	h: number;
	/** PDF.js marks the last run of a line. */
	eol: boolean;
}

/** A caret position: before character `index` of run `item` (index may equal the run length). */
export interface Caret {
	item: number;
	index: number;
}

/** The parts of a PDF.js text item that we read. */
export interface RawTextItem {
	str?: string;
	transform?: number[];
	width?: number;
	hasEOL?: boolean;
}

/** Product of two 2D affine transforms [a, b, c, d, e, f] (applies `n` first, then `m`). */
export function multiplyTransform(m: readonly number[], n: readonly number[]): number[] {
	return [
		m[0] * n[0] + m[2] * n[1],
		m[1] * n[0] + m[3] * n[1],
		m[0] * n[2] + m[2] * n[3],
		m[1] * n[2] + m[3] * n[3],
		m[0] * n[4] + m[2] * n[5] + m[4],
		m[1] * n[4] + m[3] * n[5] + m[5],
	];
}

/** Share of the font size above the baseline / below it, for the line box. */
const ASCENT = 0.85;
const DESCENT = 0.22;

/**
 * Converts PDF.js text items to boxes using the page's scale-1 viewport transform.
 * Rotated text is skipped (only horizontal runs can be highlighted for now).
 */
export function textBoxes(items: readonly RawTextItem[], viewportTransform: readonly number[]): TextBox[] {
	const boxes: TextBox[] = [];
	const unit = Math.hypot(viewportTransform[0], viewportTransform[1]) || 1;
	for (const item of items) {
		const str = item.str ?? "";
		if (!item.transform || item.transform.length < 6) continue;
		if (str.length === 0) {
			// An empty run can still end a line.
			if (item.hasEOL && boxes.length) boxes[boxes.length - 1].eol = true;
			continue;
		}
		const tx = multiplyTransform(viewportTransform, item.transform);
		if (Math.abs(tx[1]) > 1e-3 || Math.abs(tx[2]) > 1e-3) continue;
		const size = Math.hypot(tx[2], tx[3]);
		const w = (item.width ?? 0) * unit;
		if (!(size > 0) || !(w > 0)) continue;
		boxes.push({
			str,
			x: tx[4],
			y: tx[5] - size * ASCENT,
			w,
			h: size * (ASCENT + DESCENT),
			eol: Boolean(item.hasEOL),
		});
	}
	return boxes;
}

/** Typical width of a character relative to a full-width (CJK) one. */
function charWidth(ch: string): number {
	if (ch.charCodeAt(0) >= 0x2e80) return 1;
	if (/[\sijl.,:;'!|]/.test(ch)) return 0.27;
	if (/[ftrI()[\]{}\-"/\\]/.test(ch)) return 0.36;
	if (/[mM]/.test(ch)) return 0.85;
	if (/[wW@%]/.test(ch)) return 0.76;
	if (/[A-Z&+=<>]/.test(ch)) return 0.66;
	return 0.51;
}

/** Distance from the run's left edge to before character `index`. */
function offsetIn(box: TextBox, index: number): number {
	let before = 0;
	let all = 0;
	for (let i = 0; i < box.str.length; i++) {
		const w = charWidth(box.str[i]);
		if (i < index) before += w;
		all += w;
	}
	return all > 0 ? (box.w * before) / all : 0;
}

/** The caret nearest to (px, py): same line first, then horizontal position. */
export function caretAt(boxes: readonly TextBox[], px: number, py: number): Caret | null {
	let best: Caret | null = null;
	let bestScore = Infinity;
	for (let i = 0; i < boxes.length; i++) {
		const b = boxes[i];
		const dy = Math.max(0, b.y - py, py - (b.y + b.h));
		const dx = Math.max(0, b.x - px, px - (b.x + b.w));
		// Being on the right line matters far more than horizontal distance.
		const score = dy * 8 + dx;
		if (score < bestScore) {
			bestScore = score;
			best = { item: i, index: 0 };
		}
	}
	if (best) {
		const b = boxes[best.item];
		let nearest = Infinity;
		for (let i = 0; i <= b.str.length; i++) {
			const d = Math.abs(b.x + offsetIn(b, i) - px);
			if (d < nearest) {
				nearest = d;
				best.index = i;
			}
		}
	}
	return best;
}

function compareCarets(a: Caret, b: Caret): number {
	return a.item !== b.item ? a.item - b.item : a.index - b.index;
}

export interface TextSelection {
	/** Flat x, y, w, h rectangles, merged per line. */
	rects: number[];
	text: string;
}

/** Rectangles and text between two carets (in either order). */
export function selectBetween(boxes: readonly TextBox[], a: Caret, b: Caret): TextSelection {
	const [start, end] = compareCarets(a, b) <= 0 ? [a, b] : [b, a];
	const rects: number[] = [];
	let text = "";
	for (let i = start.item; i <= end.item && i < boxes.length; i++) {
		const box = boxes[i];
		const len = box.str.length;
		const s = i === start.item ? start.index : 0;
		const e = i === end.item ? end.index : len;
		if (e > s) {
			const from = offsetIn(box, s);
			addRect(rects, box.x + from, box.y, offsetIn(box, e) - from, box.h);
			text += box.str.slice(s, e);
		}
		if (i < end.item) {
			const next = boxes[i + 1];
			if (box.eol || (next && Math.abs(next.y - box.y) > box.h * 0.5)) text += "\n";
			else if (next && next.x - (box.x + box.w) > box.h * 0.15 && !box.str.endsWith(" ") && !next.str.startsWith(" ")) {
				text += " ";
			}
		}
	}
	return { rects, text: text.trim() };
}

/** Appends a rectangle, merging it into the previous one when both sit on the same line and touch. */
function addRect(rects: number[], x: number, y: number, w: number, h: number): void {
	const n = rects.length;
	if (n >= 4) {
		const px = rects[n - 4];
		const py = rects[n - 3];
		const pw = rects[n - 2];
		const ph = rects[n - 1];
		const sameLine = Math.abs(py - y) < Math.min(ph, h) * 0.5 && Math.abs(ph - h) < Math.max(ph, h) * 0.5;
		const touching = x <= px + pw + h && x + w >= px - h;
		if (sameLine && touching) {
			const minX = Math.min(px, x);
			const minY = Math.min(py, y);
			const maxX = Math.max(px + pw, x + w);
			const maxY = Math.max(py + ph, y + h);
			rects[n - 4] = minX;
			rects[n - 3] = minY;
			rects[n - 2] = maxX - minX;
			rects[n - 1] = maxY - minY;
			return;
		}
	}
	rects.push(x, y, w, h);
}

export interface ClientBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * Converts the client rectangles of a native text selection (Range.getClientRects)
 * to page rectangles in logical units, clipped to the page and merged per line.
 * `paper` is the page's painted box on screen; the page is `pageW` x `pageH` units.
 */
export function selectionToPageRects(
	clientRects: readonly ClientBox[],
	paper: ClientBox,
	pageW: number,
	pageH: number,
): number[] {
	if (!(paper.width > 0) || !(paper.height > 0)) return [];
	const sx = pageW / paper.width;
	const sy = pageH / paper.height;
	// Reading order: top to bottom, then left to right (browsers mostly do this already).
	const sorted = [...clientRects].sort((a, b) =>
		Math.abs(a.top - b.top) > Math.min(a.height, b.height) * 0.5 ? a.top - b.top : a.left - b.left,
	);
	const out: number[] = [];
	for (const r of sorted) {
		if (r.width < 0.5 || r.height < 0.5) continue;
		const left = Math.max(r.left, paper.left);
		const top = Math.max(r.top, paper.top);
		const right = Math.min(r.left + r.width, paper.left + paper.width);
		const bottom = Math.min(r.top + r.height, paper.top + paper.height);
		if (right <= left || bottom <= top) continue;
		addRect(out, (left - paper.left) * sx, (top - paper.top) * sy, (right - left) * sx, (bottom - top) * sy);
	}
	return out;
}

/** Rounds rectangle numbers to 2 decimals to keep files small. */
export function roundRects(rects: readonly number[]): number[] {
	return rects.map((v) => Math.round(v * 100) / 100);
}
