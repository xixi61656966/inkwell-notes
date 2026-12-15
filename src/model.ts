/**
 * Ink document model.
 *
 * One canvas = one JSON file in the vault. The format is designed so that two
 * devices editing the same canvas through a file-sync tool can be merged
 * without losing strokes:
 *  - every stroke has a globally unique id and is immutable once written;
 *  - erasing a stroke records its id in `deleted` (a tombstone);
 *  - merging two documents is a set union of strokes minus the union of tombstones.
 *
 * This module has no Obsidian or DOM dependencies so it can be unit tested.
 */

import { isPaper, Paper } from "./paper";
import { isPenType, PenType } from "./geometry";

export const FORMAT = "inkwell";
export const FORMAT_VERSION = 1;
/** Logical width of every canvas. Points are stored in these units. */
export const LOGICAL_WIDTH = 1000;
export const MIN_HEIGHT = 100;
export const MAX_HEIGHT = 20000;

export interface Stroke {
	id: string;
	/** CSS color, or "auto" to follow the theme's text color. */
	color: string;
	/** Base width in logical units (before pressure). */
	width: number;
	/** Flat list of x, y, pressure triples in logical units; pressure is 0..1. */
	points: number[];
	/** Creation time in ms since epoch; used for stable ordering. */
	createdAt: number;
	/** 0..1; present only for see-through strokes such as the highlighter. */
	opacity?: number;
	/** Pen type (absent = the original pressure pen). */
	pen?: PenType;
	/**
	 * Text highlight on a PDF: flat list of x, y, width, height rectangles (one
	 * per line). Such a mark has no points; it is drawn as filled rectangles.
	 */
	rects?: number[];
	/** The highlighted text, for copying. */
	text?: string;
	/** How a text mark is drawn (default "highlight"). */
	style?: MarkStyle;
	/** The user's note on a text mark. */
	note?: string;
	/** A second, shorter note shown beside the page. */
	sideNote?: string;
	/**
	 * Last edit time (ms). Text marks can be edited (style, color, notes);
	 * when two devices edited the same mark, the later edit wins on merge.
	 */
	updatedAt?: number;
	/**
	 * A placed object instead of ink: a typed text box or an image, occupying
	 * the rectangle `box` (x, y, width, height). It has no points.
	 */
	object?: "text" | "image";
	box?: number[];
	/** Text box: its text and font size (canvas units). */
	body?: string;
	fontSize?: number;
	/** Image: vault path of the image file. */
	src?: string;
}

export type MarkStyle = "highlight" | "underline" | "dashed" | "dotted" | "strike" | "box" | "comment";

export const MARK_STYLES: readonly MarkStyle[] = [
	"highlight",
	"underline",
	"dashed",
	"dotted",
	"strike",
	"box",
	"comment",
];

function isMarkStyle(value: unknown): value is MarkStyle {
	return typeof value === "string" && (MARK_STYLES as readonly string[]).includes(value);
}

/** Time of the stroke's latest version, for last-writer-wins merging of edits. */
export function versionOf(s: Stroke): number {
	return s.updatedAt ?? s.createdAt;
}

/** Valid text box or image object. */
function isObject(s: Partial<Stroke>): boolean {
	const box = s.box;
	if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => typeof n === "number" && Number.isFinite(n))) {
		return false;
	}
	if (box[2] <= 0 || box[3] <= 0) return false;
	if (s.object === "text") {
		return typeof s.body === "string" && typeof s.fontSize === "number" && s.fontSize > 0 && s.fontSize < 1000;
	}
	return s.object === "image" && typeof s.src === "string" && s.src.length > 0;
}

export function isTextHighlight(s: Stroke): boolean {
	return s.rects !== undefined;
}

/** The strokes on one surface (a Markdown canvas or one PDF page). */
export interface PageInk {
	strokes: Stroke[];
	deleted: string[];
}

export interface InkDoc extends PageInk {
	format: typeof FORMAT;
	version: number;
	width: number;
	height: number;
	/**
	 * When the height was last changed (ms since epoch; 0 = never). The most
	 * recent change wins on merge, so a canvas can be made shorter as well as taller.
	 */
	heightChangedAt: number;
	/** Background (lines, grid, dots, Cornell, color). Absent = plain, transparent. */
	paper?: Paper;
}

export class InkFormatError extends Error {}

export function createDoc(height: number): InkDoc {
	return {
		format: FORMAT,
		version: FORMAT_VERSION,
		width: LOGICAL_WIDTH,
		height: clampHeight(height),
		heightChangedAt: 0,
		strokes: [],
		deleted: [],
	};
}

/** Returns `doc` with a new height, stamped so it wins over older heights when merged. */
export function withHeight(doc: InkDoc, height: number, now: number = Date.now()): InkDoc {
	return { ...doc, height: clampHeight(height), heightChangedAt: Math.max(now, doc.heightChangedAt + 1) };
}

export function clampHeight(height: number): number {
	if (!Number.isFinite(height)) return MIN_HEIGHT;
	return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height)));
}

let idCounter = 0;
/** Unique-enough id: time + per-session counter + randomness. */
export function newStrokeId(now: number = Date.now(), random: () => number = Math.random): string {
	idCounter = (idCounter + 1) % 1679616; // 36^4
	const rand = Math.floor(random() * 2176782336) // 36^6
		.toString(36)
		.padStart(6, "0");
	return `${now.toString(36)}-${idCounter.toString(36).padStart(4, "0")}-${rand}`;
}

/** Rounds coordinates to keep files small; 2 decimals of a 1000-wide canvas is plenty. */
export function roundPoints(points: number[]): number[] {
	return points.map((v, i) => (i % 3 === 2 ? Math.round(v * 1000) / 1000 : Math.round(v * 100) / 100));
}

export function isStroke(value: unknown): value is Stroke {
	if (typeof value !== "object" || value === null) return false;
	const s = value as Record<string, unknown>;
	return (
		typeof s.id === "string" &&
		s.id.length > 0 &&
		typeof s.color === "string" &&
		typeof s.width === "number" &&
		Number.isFinite(s.width) &&
		Array.isArray(s.points) &&
		s.points.length % 3 === 0 &&
		s.points.every((n) => typeof n === "number" && Number.isFinite(n)) &&
		typeof s.createdAt === "number" &&
		(s.opacity === undefined || (typeof s.opacity === "number" && s.opacity >= 0 && s.opacity <= 1)) &&
		(s.rects === undefined ||
			(Array.isArray(s.rects) &&
				s.rects.length > 0 &&
				s.rects.length % 4 === 0 &&
				s.rects.every((n) => typeof n === "number" && Number.isFinite(n)))) &&
		(s.text === undefined || typeof s.text === "string") &&
		(s.style === undefined || isMarkStyle(s.style)) &&
		(s.pen === undefined || isPenType(s.pen)) &&
		(s.note === undefined || typeof s.note === "string") &&
		(s.sideNote === undefined || typeof s.sideNote === "string") &&
		(s.updatedAt === undefined || (typeof s.updatedAt === "number" && Number.isFinite(s.updatedAt))) &&
		(s.object === undefined || isObject(s as Partial<Stroke>)) &&
		// A stroke needs points, rectangles or an object box to be visible.
		(s.points.length > 0 || s.rects !== undefined || s.object !== undefined)
	);
}

/**
 * Parses file contents. Throws InkFormatError for anything that is not a
 * readable Inkwell document, so callers never overwrite a file they could not
 * understand. Invalid individual strokes are dropped.
 */
export function parseDoc(text: string): InkDoc {
	if (text.trim() === "") throw new InkFormatError("File is empty");
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (e) {
		throw new InkFormatError(`Not valid JSON: ${(e as Error).message}`);
	}
	if (typeof raw !== "object" || raw === null) throw new InkFormatError("Not an object");
	const obj = raw as Record<string, unknown>;
	if (obj.format !== FORMAT) throw new InkFormatError("Missing \"format\": \"inkwell\"");
	if (typeof obj.version !== "number" || obj.version > FORMAT_VERSION) {
		throw new InkFormatError(`Unsupported version ${String(obj.version)}; please update the plugin`);
	}
	const strokes = Array.isArray(obj.strokes) ? obj.strokes.filter(isStroke) : [];
	const deleted = Array.isArray(obj.deleted)
		? obj.deleted.filter((d): d is string => typeof d === "string")
		: [];
	const doc: InkDoc = {
		format: FORMAT,
		version: FORMAT_VERSION,
		width: LOGICAL_WIDTH,
		height: clampHeight(typeof obj.height === "number" ? obj.height : MIN_HEIGHT),
		heightChangedAt:
			typeof obj.heightChangedAt === "number" && Number.isFinite(obj.heightChangedAt) ? obj.heightChangedAt : 0,
		strokes: [],
		deleted: [],
	};
	if (isPaper(obj.paper)) doc.paper = obj.paper;
	return mergeDocs(doc, { ...doc, strokes, deleted });
}

export function serializeDoc(doc: InkDoc): string {
	// One stroke per line keeps diffs and sync conflict files readable.
	const strokes = doc.strokes.map((s) => "    " + JSON.stringify(s)).join(",\n");
	const head = {
		format: doc.format,
		version: doc.version,
		width: doc.width,
		height: doc.height,
		heightChangedAt: doc.heightChangedAt,
	};
	const headText = JSON.stringify(head, null, 2).slice(0, -2); // drop trailing "\n}"
	const paper = doc.paper ? `  "paper": ${JSON.stringify(doc.paper)},\n` : "";
	return (
		`${headText},\n` +
		paper +
		`  "deleted": ${JSON.stringify(doc.deleted)},\n` +
		`  "strokes": [\n${strokes}${strokes ? "\n" : ""}  ]\n}\n`
	);
}

export function compareStrokes(a: Stroke, b: Stroke): number {
	if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Merges two versions of the same canvas. Commutative, associative and
 * idempotent, so the result does not depend on which device saved first.
 */
export function mergeDocs(a: InkDoc, b: InkDoc): InkDoc {
	const ink = mergeInk(a, b);
	// Height: the most recent change wins; on a tie (e.g. both never changed) the larger one.
	const h =
		a.heightChangedAt !== b.heightChangedAt
			? a.heightChangedAt > b.heightChangedAt
				? a
				: b
			: a.height >= b.height
				? a
				: b;
	const out: InkDoc = {
		format: FORMAT,
		version: FORMAT_VERSION,
		width: LOGICAL_WIDTH,
		height: clampHeight(h.height),
		heightChangedAt: h.heightChangedAt,
		strokes: ink.strokes,
		deleted: ink.deleted,
	};
	const paper = newerPaper(a.paper, b.paper);
	if (paper) out.paper = paper;
	return out;
}

/** The more recently changed paper (ties broken deterministically). */
function newerPaper(a: Paper | undefined, b: Paper | undefined): Paper | undefined {
	if (!a) return b;
	if (!b) return a;
	if (a.changedAt !== b.changedAt) return a.changedAt > b.changedAt ? a : b;
	return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
}

/**
 * Merges two sets of strokes for the same surface (a canvas or one PDF page):
 * union of strokes minus the union of tombstones. Commutative, associative, idempotent.
 */
export function mergeInk(a: PageInk, b: PageInk): PageInk {
	const deleted = new Set<string>([...a.deleted, ...b.deleted]);
	const byId = new Map<string, Stroke>();
	for (const s of [...a.strokes, ...b.strokes]) {
		if (deleted.has(s.id)) continue;
		const existing = byId.get(s.id);
		if (!existing || newerVersion(s, existing)) byId.set(s.id, s);
	}
	return { strokes: [...byId.values()].sort(compareStrokes), deleted: [...deleted].sort() };
}

/** True if `a` should replace `b` (same id): the later edit wins, ties break deterministically. */
function newerVersion(a: Stroke, b: Stroke): boolean {
	const va = versionOf(a);
	const vb = versionOf(b);
	if (va !== vb) return va > vb;
	return JSON.stringify(a) < JSON.stringify(b);
}

/** Same strokes (by id, in order) and same tombstones. */
export function sameInk(a: PageInk, b: PageInk): boolean {
	if (a.strokes.length !== b.strokes.length || a.deleted.length !== b.deleted.length) return false;
	for (let i = 0; i < a.strokes.length; i++) {
		const x = a.strokes[i];
		const y = b.strokes[i];
		if (x.id !== y.id || versionOf(x) !== versionOf(y)) return false;
	}
	for (let i = 0; i < a.deleted.length; i++) if (a.deleted[i] !== b.deleted[i]) return false;
	return true;
}

/** Keeps the valid strokes and tombstones from untrusted JSON. */
export function readInk(raw: unknown): PageInk {
	const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	const strokes = Array.isArray(obj.strokes) ? obj.strokes.filter(isStroke) : [];
	const deleted = Array.isArray(obj.deleted) ? obj.deleted.filter((d): d is string => typeof d === "string") : [];
	return mergeInk({ strokes: [], deleted: [] }, { strokes, deleted });
}

/** True when both documents have the same visible content and tombstones. */
export function sameContent(a: InkDoc, b: InkDoc): boolean {
	if (a.height !== b.height || a.heightChangedAt !== b.heightChangedAt) return false;
	if ((a.paper?.changedAt ?? -1) !== (b.paper?.changedAt ?? -1)) return false;
	if (a.strokes.length !== b.strokes.length || a.deleted.length !== b.deleted.length) return false;
	for (let i = 0; i < a.strokes.length; i++) if (a.strokes[i].id !== b.strokes[i].id) return false;
	for (let i = 0; i < a.deleted.length; i++) if (a.deleted[i] !== b.deleted[i]) return false;
	return true;
}
