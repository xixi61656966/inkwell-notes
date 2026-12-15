import { App, loadPdfJs, TFile } from "obsidian";
import type { RawTextItem } from "./textSelect";

/* Minimal shapes of the PDF.js objects we use (PDF.js ships no types through Obsidian). */
export interface PdfViewport {
	width: number;
	height: number;
	transform: number[];
	/** Viewport (top-left, y down) point to PDF user space. */
	convertToPdfPoint(x: number, y: number): number[];
}

export interface PdfPage {
	getViewport(params: { scale: number }): PdfViewport;
	getTextContent(): Promise<{ items: RawTextItem[] }>;
}

export interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPage>;
	destroy(): Promise<void>;
}

/**
 * Opens a vault PDF with Obsidian's own PDF.js (public `loadPdfJs`). Inkwell
 * only reads page sizes and text from it; Obsidian's reader does the drawing.
 */
export async function openPdfDocument(app: App, file: TFile): Promise<PdfDocument> {
	const pdfjs = await loadPdfJs();
	const data = await app.vault.readBinary(file);
	return (await pdfjs.getDocument({ data: new Uint8Array(data) }).promise) as PdfDocument;
}
