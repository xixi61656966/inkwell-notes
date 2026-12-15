/**
 * Writes ink into PDF files with pdf-lib (MIT). No Obsidian imports, so the
 * export can be checked against real PDF files outside Obsidian.
 *
 * Everything is vector: strokes become filled outlines, text marks become
 * rectangles and lines. Highlights use the multiply blend mode, so printed text
 * stays crisp. The original PDF bytes are read, never written.
 */

import { BlendMode, LineCapStyle, PDFDocument, PDFImage, PDFPage, rgb } from "pdf-lib";
import {
	boxForInk,
	hexToRgb,
	pdfBoxOf,
	polygonPath,
	rectCorners,
	strokePath,
	ToPdf,
} from "./exportGeometry";
import { selectionBounds } from "./lasso";
import { markFillOpacity } from "./marks";
import { highlighterAlpha } from "./tools";
import type { InkDoc, PageInk, Stroke } from "./model";
import { Paper, paperGuides, paperIsDark } from "./paper";
import { writableArea } from "./pdfLayout";
import { blankKey, pageInk, PdfInkDoc } from "./pdfModel";

/** A page as shown on screen: its size in points and how to reach PDF space. */
export interface PageGeometry {
	width: number;
	height: number;
	toPdf: ToPdf;
}

export interface DrawOptions {
	/** Color for "auto" (theme colored) ink. */
	autoColor?: string;
	/** Text boxes and images, already embedded as pictures, by stroke id. */
	objects?: Map<string, PDFImage>;
	/**
	 * Fill strength as over a PDF page (default): highlights in their full
	 * color, multiplied, like on screen. False for canvases, which show them lighter.
	 */
	multiply?: boolean;
}

/** Turns a text box or image into PNG bytes (done by the UI, which can draw text and load images). */
export type Rasterize = (s: Stroke) => Promise<Uint8Array | null>;

/** Embeds every text box and image of `strokes` as a picture. Objects that fail are left out. */
export async function embedObjects(
	out: PDFDocument,
	strokes: readonly Stroke[],
	rasterize: Rasterize | undefined,
	into: Map<string, PDFImage> = new Map(),
): Promise<Map<string, PDFImage>> {
	if (!rasterize) return into;
	for (const s of strokes) {
		if (!s.object || !s.box || into.has(s.id)) continue;
		const png = await rasterize(s);
		if (png) into.set(s.id, await out.embedPng(png));
	}
	return into;
}

function drawObject(page: PDFPage, s: Stroke, toPdf: ToPdf, opts: DrawOptions): void {
	const img = opts.objects?.get(s.id);
	const b = s.box;
	if (!img || !b) return;
	const box = pdfBoxOf({ x: b[0], y: b[1], w: b[2], h: b[3] }, toPdf);
	page.drawImage(img, { x: box.x, y: box.y, width: box.w, height: box.h });
}

function colorOf(c: string, opts: DrawOptions) {
	const [r, g, b] = hexToRgb(c === "auto" ? (opts.autoColor ?? "#1e1e1e") : c);
	return rgb(r, g, b);
}

/** Draws one surface's ink onto a PDF page: marks and see-through strokes first, then ink. */
export function drawInkOnPage(page: PDFPage, ink: PageInk, toPdf: ToPdf, opts: DrawOptions = {}): void {
	// Images under everything, then marks and see-through strokes, then ink and text boxes.
	const image = (s: Stroke) => s.object === "image";
	const under = (s: Stroke) => !image(s) && (s.rects !== undefined || s.opacity !== undefined);
	const ordered = [
		...ink.strokes.filter(image),
		...ink.strokes.filter(under),
		...ink.strokes.filter((s) => !image(s) && !under(s)),
	];
	for (const s of ordered) {
		if (s.object) {
			drawObject(page, s, toPdf, opts);
			continue;
		}
		if (s.rects) {
			drawMark(page, s, toPdf, opts);
			continue;
		}
		const d = strokePath(s, toPdf);
		if (!d) continue;
		page.drawSvgPath(d, {
			x: 0,
			y: 0,
			color: colorOf(s.color, opts),
			// Pencil is slightly see-through on screen too (its grain is not exported).
			opacity:
				s.opacity !== undefined
					? highlighterAlpha(s.opacity, opts.multiply ?? true)
					: s.pen === "pencil"
						? 0.85
						: 1,
			borderWidth: 0,
			blendMode: s.opacity !== undefined ? BlendMode.Multiply : BlendMode.Normal,
		});
	}
}

function drawMark(page: PDFPage, s: Stroke, toPdf: ToPdf, opts: DrawOptions): void {
	const rects = s.rects ?? [];
	const style = s.style ?? "highlight";
	const color = colorOf(s.color, opts);
	const point = (x: number, y: number) => {
		const [px, py] = toPdf(x, y);
		return { x: px, y: py };
	};
	for (let i = 0; i + 3 < rects.length; i += 4) {
		const [x, y, w, h] = [rects[i], rects[i + 1], rects[i + 2], rects[i + 3]];
		const t = Math.max(0.8, h * 0.08);
		const corners = rectCorners(x, y, w, h);
		switch (style) {
			case "highlight":
			case "comment":
				page.drawSvgPath(polygonPath(corners, toPdf), {
					x: 0,
					y: 0,
					color,
					opacity: markFillOpacity(style, opts.multiply ?? true),
					borderWidth: 0,
					blendMode: BlendMode.Multiply,
				});
				if (style === "comment" && i + 4 >= rects.length) {
					const k = Math.min(h * 0.55, 8);
					page.drawSvgPath(
						polygonPath(
							[
								[x + w, y],
								[x + w + k, y],
								[x + w, y + k],
							],
							toPdf,
						),
						{ x: 0, y: 0, color, borderWidth: 0 },
					);
				}
				break;
			case "underline":
			case "dashed":
			case "dotted": {
				const ly = y + h - t * 0.8;
				page.drawLine({
					start: point(x, ly),
					end: point(x + w, ly),
					thickness: t,
					color,
					dashArray: style === "dashed" ? [t * 4, t * 2.5] : style === "dotted" ? [0, t * 2.2] : undefined,
					lineCap: style === "dotted" ? LineCapStyle.Round : LineCapStyle.Butt,
				});
				break;
			}
			case "strike": {
				const ly = y + h * 0.52;
				page.drawLine({ start: point(x, ly), end: point(x + w, ly), thickness: t, color });
				break;
			}
			case "box":
				page.drawSvgPath(polygonPath(rectCorners(x - t / 2, y - t / 2, w + t, h + t), toPdf), {
					x: 0,
					y: 0,
					borderColor: color,
					borderWidth: t,
				});
				break;
		}
	}
	if ((s.note || s.sideNote) && rects.length >= 4) {
		// A dot after the last line: this mark has a note.
		const n = rects.length - 4;
		const r = Math.max(1.5, rects[n + 3] * 0.16);
		page.drawCircle({ ...point(rects[n] + rects[n + 2] + r * 1.6, rects[n + 1] + r), size: r, color });
	}
}

/**
 * A copy of `original` with the ink drawn in and the blank pages inserted.
 * With `margins`, pages grow to show ink written in their margins.
 */
export async function exportPdfWithInk(
	original: Uint8Array,
	doc: PdfInkDoc,
	geometryOf: (page: number) => Promise<PageGeometry>,
	opts: { margins: boolean; rasterize?: Rasterize },
): Promise<Uint8Array> {
	const out = await PDFDocument.load(original, { ignoreEncryption: true, updateMetadata: false });
	const count = out.getPageCount();
	const objects = new Map<string, PDFImage>();
	for (const key of Object.keys(doc.pages)) await embedObjects(out, doc.pages[key].strokes, opts.rasterize, objects);
	// Back to front, so inserting blank pages does not shift pages still to do.
	for (let n = count; n >= 1; n--) {
		const g = await geometryOf(n);
		const page = out.getPage(n - 1);
		const ink = pageInk(doc, n);
		if (ink.strokes.length) {
			if (opts.margins) {
				const box = boxForInk(g.width, g.height, selectionBounds(ink.strokes), toBox(writableArea(g.width, g.height, true)));
				if (box) growPage(page, pdfBoxOf(box, g.toPdf));
			}
			drawInkOnPage(page, ink, g.toPdf, { objects });
		}
		const blanks = doc.blanks.filter((b) => b.after === n);
		for (let k = blanks.length - 1; k >= 0; k--) {
			const bp = out.insertPage(n, [g.width, g.height]);
			drawInkOnPage(bp, pageInk(doc, blankKey(blanks[k].id)), (x, y) => [x, g.height - y], { objects });
		}
	}
	return out.save();
}

function toBox(a: { ox: number; oy: number; w: number; h: number }) {
	return { x: a.ox, y: a.oy, w: a.w, h: a.h };
}

/** Enlarges a page's visible area to include `box` (PDF space). */
function growPage(page: PDFPage, box: { x: number; y: number; w: number; h: number }): void {
	const m = page.getMediaBox();
	const x = Math.min(m.x, box.x);
	const y = Math.min(m.y, box.y);
	const w = Math.max(m.x + m.width, box.x + box.w) - x;
	const h = Math.max(m.y + m.height, box.y + box.h) - y;
	page.setMediaBox(x, y, w, h);
	page.setCropBox(x, y, w, h);
}

/** Canvas page width in points (A4 width); the canvas is scaled to fit it. */
export const CANVAS_PDF_WIDTH = 595;

/** A one-page vector PDF of a Markdown canvas, with its paper. */
export async function canvasToPdf(doc: InkDoc, rasterize?: Rasterize): Promise<Uint8Array> {
	const s = CANVAS_PDF_WIDTH / doc.width;
	const out = await PDFDocument.create();
	const objects = await embedObjects(out, doc.strokes, rasterize);
	const page = out.addPage([CANVAS_PDF_WIDTH, doc.height * s]);
	const toPdf: ToPdf = (x, y) => [x * s, (doc.height - y) * s];
	const paper = doc.paper;
	const dark = paper ? paperIsDark(paper) === true : false;
	if (paper) drawPaper(page, paper, doc.width, doc.height, s);
	drawInkOnPage(page, doc, toPdf, { autoColor: dark ? "#ececec" : "#1e1e1e", objects, multiply: false });
	return out.save();
}

function drawPaper(page: PDFPage, paper: Paper, w: number, h: number, s: number): void {
	if (paper.color !== "transparent") {
		const [r, g, b] = hexToRgb(paper.color);
		page.drawRectangle({ x: 0, y: 0, width: w * s, height: h * s, color: rgb(r, g, b) });
	}
	const dark = paperIsDark(paper) === true;
	const ink = dark ? rgb(1, 1, 1) : rgb(60 / 255, 90 / 255, 140 / 255);
	const guides = paperGuides(paper, w, h);
	const line = (flat: number[], opacity: number, thickness: number) => {
		for (let i = 0; i + 3 < flat.length; i += 4) {
			page.drawLine({
				start: { x: flat[i] * s, y: (h - flat[i + 1]) * s },
				end: { x: flat[i + 2] * s, y: (h - flat[i + 3]) * s },
				thickness,
				color: ink,
				opacity,
			});
		}
	};
	line(guides.lines, dark ? 0.14 : 0.22, 0.5);
	line(guides.strong, dark ? 0.3 : 0.42, 0.8);
	for (let i = 0; i + 1 < guides.dots.length; i += 2) {
		page.drawCircle({ x: guides.dots[i] * s, y: (h - guides.dots[i + 1]) * s, size: 0.7, color: ink, opacity: dark ? 0.3 : 0.38 });
	}
}
