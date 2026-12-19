import { App, loadPdfJs, TFile } from "obsidian";
import type { OutlineNode } from "./outline";
import type { RawTextItem } from "./textSelect";

/* Minimal shapes of the PDF.js objects we use (PDF.js ships no types through Obsidian). */
export interface PdfViewport {
	width: number;
	height: number;
	transform: number[];
	/** Viewport (top-left, y down) point to PDF user space. */
	convertToPdfPoint(x: number, y: number): number[];
	/** PDF user space point to the viewport (top-left, y down). */
	convertToViewportPoint(x: number, y: number): number[];
}

export interface PdfPage {
	getViewport(params: { scale: number }): PdfViewport;
	getTextContent(): Promise<{ items: RawTextItem[] }>;
	/** Draws the page into a 2D canvas context (used for search previews). */
	render(params: {
		canvasContext: CanvasRenderingContext2D;
		viewport: PdfViewport;
		/** Extra transform applied before drawing (used to draw only a region of the page). */
		transform?: number[];
	}): { promise: Promise<void> };
}

/** One entry of the document outline (bookmarks). */
export interface PdfOutlineItem {
	title: string;
	/** A named destination, or an explicit one whose first element is a page reference (or index). */
	dest: string | unknown[] | null;
	items: PdfOutlineItem[];
}

export interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPage>;
	getOutline(): Promise<PdfOutlineItem[] | null>;
	getDestination(id: string): Promise<unknown[] | null>;
	/** 0-based index of the page a reference points to. */
	getPageIndex(ref: unknown): Promise<number>;
	destroy(): Promise<void>;
}

/** The outline with each entry's page (1-based) and height on it resolved; [] when the PDF has none. */
export async function readOutline(pdf: PdfDocument): Promise<OutlineNode[]> {
	const placeOf = async (dest: PdfOutlineItem["dest"]): Promise<{ page: number | null; y?: number }> => {
		let page: number | null = null;
		try {
			const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
			if (!Array.isArray(explicit)) return { page };
			const target: unknown = explicit[0];
			if (typeof target === "number") page = target + 1;
			else if (target && typeof target === "object") page = (await pdf.getPageIndex(target)) + 1;
			// [page, {name: "XYZ"}, left, top, zoom] or [page, {name: "FitH"}, top]: where on the page.
			const kind = (explicit[1] as { name?: string } | undefined)?.name;
			const top: unknown = kind === "XYZ" ? explicit[3] : kind === "FitH" || kind === "FitBH" ? explicit[2] : null;
			if (page === null || typeof top !== "number") return { page };
			const left = kind === "XYZ" && typeof explicit[2] === "number" ? explicit[2] : 0;
			const y = (await pdf.getPage(page)).getViewport({ scale: 1 }).convertToViewportPoint(left, top)[1];
			return { page, y: Math.max(0, y) };
		} catch {
			// A broken bookmark: keep what is known of it.
			return { page };
		}
	};
	const convert = async (items: readonly PdfOutlineItem[]): Promise<OutlineNode[]> =>
		Promise.all(
			items.map(async (it) => ({
				title: typeof it.title === "string" ? it.title : "",
				...(await placeOf(it.dest)),
				items: await convert(Array.isArray(it.items) ? it.items : []),
			})),
		);
	try {
		return await convert((await pdf.getOutline()) ?? []);
	} catch {
		return [];
	}
}

/**
 * Where Obsidian's copy of PDF.js keeps its helper files: character maps
 * (needed for the text of many Chinese, Japanese and Korean PDFs), the
 * standard fonts, and the decoders for JPEG 2000 images and colour profiles
 * (PDF.js 5 decodes those with WebAssembly; without them, scanned pages draw
 * blank). These are the locations Obsidian's own reader uses; if a future
 * Obsidian moves them, PDF.js just falls back as before.
 */
const PDFJS_RESOURCES = {
	cMapUrl: "/lib/pdfjs/cmaps/",
	cMapPacked: true,
	standardFontDataUrl: "/lib/pdfjs/standard_fonts/",
	wasmUrl: "/lib/pdfjs/wasm/",
	iccUrl: "/lib/pdfjs/iccs/",
	isEvalSupported: false,
};

/**
 * Opens a vault PDF with Obsidian's own PDF.js (public `loadPdfJs`). Inkwell
 * only reads page sizes and text from it; Obsidian's reader does the drawing.
 */
export async function openPdfDocument(app: App, file: TFile): Promise<PdfDocument> {
	const pdfjs = await loadPdfJs();
	const data = await app.vault.readBinary(file);
	return (await pdfjs.getDocument({ data: new Uint8Array(data), ...PDFJS_RESOURCES }).promise) as PdfDocument;
}

/**
 * Region `r` of page `n` (page units at scale 1, origin top-left) drawn into
 * a new canvas of `doc`, `cssWidth` CSS pixels wide at `ratio` device pixels
 * per CSS pixel (kept under ~16 million pixels). Null when drawing fails.
 */
export async function renderRegion(
	pdf: PdfDocument,
	n: number,
	r: { x: number; y: number; w: number; h: number },
	cssWidth: number,
	doc: Document,
	ratio: number,
): Promise<HTMLCanvasElement | null> {
	if (!(r.w > 0) || !(r.h > 0)) return null;
	try {
		const page = await pdf.getPage(n);
		const scale = Math.min((cssWidth * ratio) / r.w, Math.sqrt(16e6 / (r.w * r.h)));
		const viewport = page.getViewport({ scale });
		const canvas = doc.createElement("canvas");
		canvas.width = Math.max(1, Math.round(r.w * scale));
		canvas.height = Math.max(1, Math.round(r.h * scale));
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		await page.render({ canvasContext: ctx, viewport, transform: [1, 0, 0, 1, -r.x * scale, -r.y * scale] }).promise;
		return canvas;
	} catch (err) {
		console.warn("Inkwell: could not draw a region of page", n, err);
		return null;
	}
}
