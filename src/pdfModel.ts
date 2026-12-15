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

export interface PdfInkDoc {
	format: typeof PDF_FORMAT;
	version: number;
	/** Vault path of the annotated PDF (informational; updated when the PDF is renamed). */
	pdf: string;
	/** Keyed by 1-based page number as a string. Pages without ink are omitted. */
	pages: Record<string, PageInk>;
}

const EMPTY: PageInk = { strokes: [], deleted: [] };

export function createPdfDoc(pdfPath: string): PdfInkDoc {
	return { format: PDF_FORMAT, version: PDF_FORMAT_VERSION, pdf: pdfPath, pages: {} };
}

export function pageInk(doc: PdfInkDoc, page: number): PageInk {
	return doc.pages[String(page)] ?? EMPTY;
}

function isEmpty(ink: PageInk): boolean {
	return ink.strokes.length === 0 && ink.deleted.length === 0;
}

export function withPageInk(doc: PdfInkDoc, page: number, ink: PageInk): PdfInkDoc {
	const pages = { ...doc.pages };
	if (isEmpty(ink)) delete pages[String(page)];
	else pages[String(page)] = ink;
	return { ...doc, pages };
}

function sortedPageKeys(pages: Record<string, PageInk>): string[] {
	return Object.keys(pages)
		.filter((k) => /^[1-9]\d*$/.test(k))
		.sort((a, b) => Number(a) - Number(b));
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
		if (!/^[1-9]\d*$/.test(key)) continue;
		doc = withPageInk(doc, Number(key), readInk(rawPages[key]));
	}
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
		`  "pages": {${pages.length ? "\n" + pages.join(",\n") + "\n  " : ""}}\n` +
		`}\n`
	);
}

/** Page-by-page merge. Commutative, associative and idempotent. */
export function mergePdfDocs(a: PdfInkDoc, b: PdfInkDoc): PdfInkDoc {
	const keys = new Set([...Object.keys(a.pages), ...Object.keys(b.pages)]);
	let doc = createPdfDoc(a.pdf >= b.pdf ? a.pdf : b.pdf);
	for (const k of keys) {
		if (!/^[1-9]\d*$/.test(k)) continue;
		doc = withPageInk(doc, Number(k), mergeInk(a.pages[k] ?? EMPTY, b.pages[k] ?? EMPTY));
	}
	return doc;
}

export function samePdfContent(a: PdfInkDoc, b: PdfInkDoc): boolean {
	if (a.pdf !== b.pdf) return false;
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

/**
 * Where the ink for `pdfPath` is stored: "<folder>/PDF/<name>-<hash>.json".
 * The readable name helps people find it; the hash keeps same-named PDFs apart.
 */
export function pdfInkPath(folder: string, pdfPath: string): string {
	const file = pdfPath.split("/").pop() ?? pdfPath;
	const base =
		file
			.replace(/\.pdf$/i, "")
			.replace(/[\\/:*?"<>|#^[\]]/g, "_")
			.trim()
			.slice(0, 60) || "pdf";
	const cleanFolder = folder
		.replace(/\\/g, "/")
		.split("/")
		.filter((p) => p && p !== ".")
		.join("/");
	const dir = cleanFolder ? `${cleanFolder}/PDF` : "PDF";
	return `${dir}/${base}-${hashPath(pdfPath)}.json`;
}
