/**
 * Text boxes and images placed on a surface. They are stored like strokes
 * (same ids, tombstones, undo and sync), with a box instead of points.
 * Pure module, unit tested.
 */

import { newStrokeId, Stroke } from "./model";

/** Line height as a multiple of the font size. */
export const TEXT_LINE_HEIGHT = 1.35;

/** Font sizes offered for text boxes (canvas units; the canvas is 1000 wide). */
export const FONT_SIZES = [16, 20, 24, 32, 44] as const;
export const DEFAULT_FONT_SIZE = 24;

/** Fonts for text boxes: the same everywhere, with common CJK fallbacks. */
export const TEXT_FONT_FAMILY =
	'-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", Roboto, "Helvetica Neue", Arial, sans-serif';

export function textFont(size: number): string {
	return `${size}px ${TEXT_FONT_FAMILY}`;
}

export function isTextObject(s: Stroke): boolean {
	return s.object === "text";
}

export function isImageObject(s: Stroke): boolean {
	return s.object === "image";
}

/** Characters that may break anywhere (CJK ideographs, kana, hangul, full-width forms). */
function breaksAnywhere(ch: string): boolean {
	const c = ch.codePointAt(0) ?? 0;
	return (
		(c >= 0x2e80 && c <= 0x9fff) ||
		(c >= 0xac00 && c <= 0xd7af) ||
		(c >= 0xf900 && c <= 0xfaff) ||
		(c >= 0xff00 && c <= 0xffef) ||
		(c >= 0x20000 && c <= 0x2fa1f)
	);
}

/**
 * Splits text into lines no wider than `maxWidth`: at newlines, after spaces,
 * around CJK characters, and inside words only when a word alone is too wide.
 */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
	const out: string[] = [];
	for (const para of text.split(/\r?\n/)) {
		let line = "";
		let wrapped = false;
		for (const token of tokens(para)) {
			const space = token.trim() === "";
			// Spaces at the start of a wrapped line are dropped.
			if (!line && space && wrapped) continue;
			if (measure(line + token) <= maxWidth) {
				line += token;
				continue;
			}
			if (space) {
				out.push(line.trimEnd());
				line = "";
				wrapped = true;
				continue;
			}
			if (line.trim()) {
				out.push(line.trimEnd());
				line = "";
				wrapped = true;
			}
			// A word wider than the line is cut where it overflows.
			for (const ch of Array.from(token)) {
				if (line && measure(line + ch) > maxWidth) {
					out.push(line);
					line = "";
					wrapped = true;
				}
				line += ch;
			}
		}
		out.push(line.trimEnd());
	}
	return out;
}

/** Words, runs of spaces, and single CJK characters (which may break anywhere). */
function tokens(text: string): string[] {
	const out: string[] = [];
	let cur = "";
	let curSpace = false;
	for (const ch of Array.from(text)) {
		if (breaksAnywhere(ch)) {
			if (cur) out.push(cur);
			out.push(ch);
			cur = "";
			continue;
		}
		const space = ch === " " || ch === "\t";
		if (cur && space !== curSpace) {
			out.push(cur);
			cur = "";
		}
		cur += ch;
		curSpace = space;
	}
	if (cur) out.push(cur);
	return out;
}

/** Width of the widest line. */
export function widestLine(lines: readonly string[], measure: (s: string) => number): number {
	let w = 0;
	for (const l of lines) w = Math.max(w, measure(l));
	return w;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * A new text box at (x, y) (its top-left corner). Lines wrap at `maxWidth`;
 * the box is as wide as the widest line. `measure` must use the font size.
 */
export function createTextObject(
	body: string,
	x: number,
	y: number,
	fontSize: number,
	color: string,
	maxWidth: number,
	measure: (s: string) => number,
	now: number = Date.now(),
): Stroke {
	const lines = wrapText(body, maxWidth, measure);
	const w = Math.min(maxWidth, Math.ceil(widestLine(lines, measure)) + 1);
	return {
		id: newStrokeId(now),
		color,
		width: 0,
		points: [],
		createdAt: now,
		object: "text",
		box: [round2(x), round2(y), Math.max(round2(fontSize), w), round2(lines.length * fontSize * TEXT_LINE_HEIGHT)],
		body,
		fontSize,
	};
}

/** The same text box with new text; it keeps its width, and its height follows the lines. */
export function retextObject(s: Stroke, body: string, measure: (s: string) => number, now: number = Date.now()): Stroke {
	const [x, y, w] = s.box ?? [0, 0, 100];
	const size = s.fontSize ?? DEFAULT_FONT_SIZE;
	const lines = wrapText(body, w, measure);
	return { ...s, body, box: [x, y, w, round2(lines.length * size * TEXT_LINE_HEIGHT)], updatedAt: now };
}

/**
 * Box for an image of natural size `natW` × `natH`, centered on (cx, cy),
 * at most `maxW` wide and `maxH` tall, keeping its proportions.
 */
export function imageBox(natW: number, natH: number, cx: number, cy: number, maxW: number, maxH: number): number[] {
	const w0 = natW > 0 ? natW : 1;
	const h0 = natH > 0 ? natH : 1;
	const k = Math.min(1, maxW / w0, maxH / h0);
	const w = round2(w0 * k);
	const h = round2(h0 * k);
	return [round2(cx - w / 2), round2(cy - h / 2), w, h];
}

export function createImageObject(src: string, box: number[], now: number = Date.now()): Stroke {
	return { id: newStrokeId(now), color: "auto", width: 0, points: [], createdAt: now, object: "image", box, src };
}

/** The topmost text box containing (x, y). */
export function textObjectAt(strokes: readonly Stroke[], x: number, y: number): Stroke | null {
	for (let i = strokes.length - 1; i >= 0; i--) {
		const s = strokes[i];
		const b = s.box;
		if (s.object === "text" && b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]) return s;
	}
	return null;
}

/**
 * The object (text box or image) a press at (x, y) grabs: text boxes first,
 * since they are drawn above images; the topmost of each kind.
 */
export function objectAt(strokes: readonly Stroke[], x: number, y: number): Stroke | null {
	const text = textObjectAt(strokes, x, y);
	if (text) return text;
	for (let i = strokes.length - 1; i >= 0; i--) {
		const s = strokes[i];
		const b = s.box;
		if (s.object === "image" && b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]) return s;
	}
	return null;
}

/** Image file extensions that can be inserted. */
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"];

/** File extension for an image of this media type, or null if it cannot be inserted. */
export function imageExtension(type: string): string | null {
	const sub = /^image\/([\w.+-]+)/.exec(type.toLowerCase())?.[1];
	if (!sub) return null;
	const ext = sub === "jpeg" ? "jpg" : sub === "svg+xml" ? "svg" : sub === "x-ms-bmp" ? "bmp" : sub;
	return IMAGE_EXTENSIONS.includes(ext) ? ext : null;
}

export function isImagePath(path: string): boolean {
	const ext = path.split(".").pop()?.toLowerCase() ?? "";
	return IMAGE_EXTENSIONS.includes(ext);
}
