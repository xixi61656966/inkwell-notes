/**
 * Ink written on a PDF, stored in its own JSON file (the PDF itself is never modified).
 *
 * Coordinates are PDF points of the page at scale 1 (as reported by PDF.js),
 * so ink stays in place at every zoom level and on every device.
 * Each page merges independently with the same rules as a Markdown canvas.
 */

import { InkFormatError, mergeInk, PageInk, readInk, sameInk } from "./model";

export const PDF_FORMAT = "inkwell-pdf";
export const PDF_FORMAT_VERSION = 1;

/** A blank page for handwriting, shown after PDF page `after`. */
export interface BlankPage {
	id: string;
	after: number;
	createdAt: number;
}

export interface PdfInkDoc {
	format: typeof PDF_FORMAT;
	version: number;
	/** Vault path of the annotated PDF (informational; updated when the PDF is renamed). */
	pdf: string;
	/**
	 * Keyed by 1-based page number as a string, or "b:<id>" for a blank page.
	 * Pages without ink are omitted.
	 */
	pages: Record<string, PageInk>;
	/** Blank pages inserted between PDF pages (the PDF itself is not changed). */
	blanks: BlankPage[];
	/** Ids of removed blank pages (kept so a removal also syncs). */
	blanksDeleted: string[];
}

/** A page key: a PDF page number or a blank page. */
export type PageKey = number | string;

const PAGE_KEY = /^(?:[1-9]\d*|b:[A-Za-z0-9_-]+)$/;
const EMPTY: PageInk = { strokes: [], deleted: [] };

export function blankKey(id: string): string {
	return `b:${id}`;
}

export function createPdfDoc(pdfPath: string): PdfInkDoc {
	return { format: PDF_FORMAT, version: PDF_FORMAT_VERSION, pdf: pdfPath, pages: {}, blanks: [], blanksDeleted: [] };
}

export function pageInk(doc: PdfInkDoc, page: PageKey): PageInk {
	return doc.pages[String(page)] ?? EMPTY;
}

function isEmpty(ink: PageInk): boolean {
	return ink.strokes.length === 0 && ink.deleted.length === 0;
}

export function withPageInk(doc: PdfInkDoc, page: PageKey, ink: PageInk): PdfInkDoc {
	const pages = { ...doc.pages };
	if (isEmpty(ink)) delete pages[String(page)];
	else pages[String(page)] = ink;
	return { ...doc, pages };
}

/** PDF pages in order, then blank pages by id. */
function sortedPageKeys(pages: Record<string, PageInk>): string[] {
	const keys = Object.keys(pages).filter((k) => PAGE_KEY.test(k));
	const num = keys.filter((k) => !k.startsWith("b:")).sort((a, b) => Number(a) - Number(b));
	const blank = keys.filter((k) => k.startsWith("b:")).sort();
	return [...num, ...blank];
}

function compareBlanks(a: BlankPage, b: BlankPage): number {
	return a.after - b.after || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function isBlankPage(value: unknown): value is BlankPage {
	if (typeof value !== "object" || value === null) return false;
	const b = value as Record<string, unknown>;
	return (
		typeof b.id === "string" &&
		/^[A-Za-z0-9_-]+$/.test(b.id) &&
		typeof b.after === "number" &&
		Number.isInteger(b.after) &&
		b.after >= 0 &&
		typeof b.createdAt === "number"
	);
}

/** Union of blank pages minus removed ones, in display order. */
function mergeBlanks(a: readonly BlankPage[], b: readonly BlankPage[], deleted: ReadonlySet<string>): BlankPage[] {
	const byId = new Map<string, BlankPage>();
	for (const p of [...a, ...b]) {
		if (deleted.has(p.id)) continue;
		const prev = byId.get(p.id);
		if (!prev || JSON.stringify(p) < JSON.stringify(prev)) byId.set(p.id, p);
	}
	return [...byId.values()].sort(compareBlanks);
}

/** Adds a blank page after PDF page `after`. */
export function addBlankPage(doc: PdfInkDoc, page: BlankPage): PdfInkDoc {
	return { ...doc, blanks: mergeBlanks(doc.blanks, [page], new Set(doc.blanksDeleted)) };
}

/** Removes a blank page (its ink stays in the file, out of sight). */
export function removeBlankPage(doc: PdfInkDoc, id: string): PdfInkDoc {
	const blanksDeleted = [...new Set([...doc.blanksDeleted, id])].sort();
	return { ...doc, blanks: doc.blanks.filter((b) => b.id !== id), blanksDeleted };
}

export function parsePdfDoc(text: string): PdfInkDoc {
	if (text.trim() === "") throw new InkFormatError("File is empty");
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (e) {
		throw new InkFormatError(`Not valid JSON: ${(e as Error).message}`);
	}
	if (typeof raw !== "object" || raw === null) throw new InkFormatError("Not an object");
	const obj = raw as Record<string, unknown>;
	if (obj.format !== PDF_FORMAT) throw new InkFormatError(`Missing "format": "${PDF_FORMAT}"`);
	if (typeof obj.version !== "number" || obj.version > PDF_FORMAT_VERSION) {
		throw new InkFormatError(`Unsupported version ${String(obj.version)}; please update the plugin`);
	}
	const rawPages = typeof obj.pages === "object" && obj.pages !== null ? (obj.pages as Record<string, unknown>) : {};
	let doc = createPdfDoc(typeof obj.pdf === "string" ? obj.pdf : "");
	for (const key of Object.keys(rawPages)) {
		if (!PAGE_KEY.test(key)) continue;
		doc = withPageInk(doc, key, readInk(rawPages[key]));
	}
	const deleted = Array.isArray(obj.blanksDeleted)
		? obj.blanksDeleted.filter((d): d is string => typeof d === "string")
		: [];
	const blanks = Array.isArray(obj.blanks) ? obj.blanks.filter(isBlankPage) : [];
	doc.blanksDeleted = [...new Set(deleted)].sort();
	doc.blanks = mergeBlanks(blanks, [], new Set(deleted));
	return doc;
}

export function serializePdfDoc(doc: PdfInkDoc): string {
	const keys = sortedPageKeys(doc.pages);
	const pages = keys.map((k) => {
		const ink = doc.pages[k];
		const strokes = ink.strokes.map((s) => "        " + JSON.stringify(s)).join(",\n");
		return (
			`    ${JSON.stringify(k)}: {\n` +
			`      "deleted": ${JSON.stringify(ink.deleted)},\n` +
			`      "strokes": [\n${strokes}${strokes ? "\n" : ""}      ]\n` +
			`    }`
		);
	});
	return (
		`{\n` +
		`  "format": ${JSON.stringify(doc.format)},\n` +
		`  "version": ${doc.version},\n` +
		`  "pdf": ${JSON.stringify(doc.pdf)},\n` +
		(doc.blanks.length ? `  "blanks": ${JSON.stringify(doc.blanks)},\n` : "") +
		(doc.blanksDeleted.length ? `  "blanksDeleted": ${JSON.stringify(doc.blanksDeleted)},\n` : "") +
		`  "pages": {${pages.length ? "\n" + pages.join(",\n") + "\n  " : ""}}\n` +
		`}\n`
	);
}

/** Page-by-page merge. Commutative, associative and idempotent. */
export function mergePdfDocs(a: PdfInkDoc, b: PdfInkDoc): PdfInkDoc {
	const keys = new Set([...Object.keys(a.pages), ...Object.keys(b.pages)]);
	let doc = createPdfDoc(a.pdf >= b.pdf ? a.pdf : b.pdf);
	for (const k of keys) {
		if (!PAGE_KEY.test(k)) continue;
		doc = withPageInk(doc, k, mergeInk(a.pages[k] ?? EMPTY, b.pages[k] ?? EMPTY));
	}
	const deleted = new Set([...a.blanksDeleted, ...b.blanksDeleted]);
	doc.blanksDeleted = [...deleted].sort();
	doc.blanks = mergeBlanks(a.blanks, b.blanks, deleted);
	return doc;
}

export function samePdfContent(a: PdfInkDoc, b: PdfInkDoc): boolean {
	if (a.pdf !== b.pdf) return false;
	if (JSON.stringify(a.blanks) !== JSON.stringify(b.blanks)) return false;
	if (a.blanksDeleted.join("|") !== b.blanksDeleted.join("|")) return false;
	const ka = sortedPageKeys(a.pages);
	const kb = sortedPageKeys(b.pages);
	if (ka.length !== kb.length) return false;
	for (let i = 0; i < ka.length; i++) {
		if (ka[i] !== kb[i] || !sameInk(a.pages[ka[i]], b.pages[kb[i]])) return false;
	}
	return true;
}

/** FNV-1a 32-bit hash as 8 hex digits; used to keep sidecar names unique per PDF path. */
export function hashPath(path: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < path.length; i++) {
		h ^= path.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

/** A PDF's file name without ".pdf", safe for a file name and at most 60 characters. */
function inkBaseName(pdfPath: string): string {
	const file = pdfPath.split("/").pop() ?? pdfPath;
	return (
		file
			.replace(/\.pdf$/i, "")
			.replace(/[\\/:*?"<>|#^[\]]/g, "_")
			.trim()
			.slice(0, 60) || "pdf"
	);
}

function cleanFolder(folder: string): string {
	return folder
		.replace(/\\/g, "/")
		.split("/")
		.filter((p) => p && p !== ".")
		.join("/");
}

/**
 * Where the ink for `pdfPath` is stored: "<folder>/PDF/<name>-<hash>.json".
 * The readable name helps people find it; the hash keeps same-named PDFs apart.
 */
export function pdfInkPath(folder: string, pdfPath: string): string {
	const clean = cleanFolder(folder);
	const dir = clean ? `${clean}/PDF` : "PDF";
	return `${dir}/${inkBaseName(pdfPath)}-${hashPath(pdfPath)}.json`;
}

/** The ink file for `pdfPath` inside `dir` (an attachment folder): "<name>-<hash>.inkwell.json". */
export function pdfInkPathIn(dir: string, pdfPath: string): string {
	const clean = cleanFolder(dir);
	const name = `${inkBaseName(pdfPath)}-${hashPath(pdfPath)}.inkwell.json`;
	return clean ? `${clean}/${name}` : name;
}

/**
 * The folder Obsidian puts attachments of `sourcePath` in, from its
 * "Default location for new attachments" setting (`attachmentFolderPath`):
 * "/" or "" is the vault root, "./" the file's own folder, "./sub" a subfolder
 * next to the file, anything else that folder.
 */
export function attachmentFolderFor(setting: string, sourcePath: string): string {
	const parent = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
	const s = setting.trim();
	if (s === "" || s === "/") return "";
	if (s === "." || s === "./") return parent;
	if (s.startsWith("./")) return cleanFolder(parent ? `${parent}/${s.slice(2)}` : s.slice(2));
	return cleanFolder(s);
}
