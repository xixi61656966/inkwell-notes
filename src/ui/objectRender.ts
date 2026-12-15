/**
 * Drawing text boxes and images on a 2D canvas, and the shared image cache.
 */

import { TEXT_LINE_HEIGHT, textFont, wrapText } from "../objects";
import type { Stroke } from "../model";

/** Turns a vault path into a URL the page can load (set once by the plugin). */
let resolveUrl: (src: string) => string | null = () => null;
const images = new Map<string, { img: HTMLImageElement; state: "loading" | "ready" | "failed" }>();
const listeners = new Set<(src: string) => void>();

export function configureImages(resolve: (src: string) => string | null): void {
	resolveUrl = resolve;
}

/** Calls `fn` with an image's vault path whenever it finishes loading; returns an unsubscribe. */
export function onImageLoad(fn: (src: string) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** Forgets a cached image (after the file changed), so it is loaded again. */
export function forgetImage(src: string): void {
	images.delete(src);
}

/** The loaded image, or null while it loads (listeners are told when it is ready) or if it failed. */
export function cachedImage(src: string): HTMLImageElement | null {
	let entry = images.get(src);
	if (!entry) {
		const url = resolveUrl(src);
		const img = new Image();
		entry = { img, state: url ? "loading" : "failed" };
		images.set(src, entry);
		if (url) {
			const e = entry;
			img.onload = () => {
				e.state = "ready";
				for (const fn of [...listeners]) fn(src);
			};
			img.onerror = () => {
				e.state = "failed";
				for (const fn of [...listeners]) fn(src);
			};
			img.src = url;
		}
	}
	return entry.state === "ready" ? entry.img : null;
}

/** Waits for an image (for export). */
export function loadImage(src: string): Promise<HTMLImageElement | null> {
	const ready = cachedImage(src);
	if (ready) return Promise.resolve(ready);
	const entry = images.get(src);
	if (!entry || entry.state === "failed") return Promise.resolve(null);
	return new Promise((resolve) => {
		const stop = onImageLoad((s) => {
			if (s !== src) return;
			stop();
			resolve(entry.state === "ready" ? entry.img : null);
		});
	});
}

/** Reusable 2D context for measuring text. */
let measureCtx: CanvasRenderingContext2D | null = null;

/** A width function for text in the given font size. */
export function textMeasurer(fontSize: number): (s: string) => number {
	if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
	const ctx = measureCtx;
	if (!ctx) return (s) => s.length * fontSize * 0.6;
	const font = textFont(fontSize);
	return (s) => {
		ctx.font = font;
		return ctx.measureText(s).width;
	};
}

/**
 * Draws a text box or an image in logical coordinates. `color` is the
 * resolved text color. Images still loading are drawn as a faint placeholder.
 */
export function drawObject(ctx: CanvasRenderingContext2D, s: Stroke, color: string, placeholder = true): void {
	const b = s.box;
	if (!b) return;
	const [x, y, w, h] = b;
	if (s.object === "image" && s.src) {
		const img = cachedImage(s.src);
		if (img) {
			ctx.drawImage(img, x, y, w, h);
		} else if (placeholder) {
			ctx.save();
			ctx.fillStyle = "rgba(128, 128, 128, 0.12)";
			ctx.fillRect(x, y, w, h);
			ctx.strokeStyle = "rgba(128, 128, 128, 0.5)";
			ctx.lineWidth = Math.max(0.5, Math.min(w, h) * 0.004);
			ctx.setLineDash([ctx.lineWidth * 6, ctx.lineWidth * 4]);
			ctx.strokeRect(x, y, w, h);
			ctx.restore();
		}
		return;
	}
	if (s.object === "text") {
		const size = s.fontSize ?? 20;
		const lines = wrapText(s.body ?? "", w, textMeasurer(size));
		ctx.save();
		ctx.font = textFont(size);
		ctx.fillStyle = color;
		ctx.textBaseline = "middle";
		const lh = size * TEXT_LINE_HEIGHT;
		lines.forEach((line, i) => ctx.fillText(line, x, y + lh * (i + 0.5)));
		ctx.restore();
	}
}

/**
 * One object as a PNG at `pxPerUnit` pixels per logical unit (for PDF export),
 * or null if its image cannot be loaded.
 */
export async function rasterizeObject(s: Stroke, color: string, pxPerUnit: number): Promise<Uint8Array | null> {
	const b = s.box;
	if (!b) return null;
	if (s.object === "image" && s.src) {
		const img = await loadImage(s.src);
		if (!img) return null;
		// Keep the picture's own detail, within reason.
		pxPerUnit = Math.max(pxPerUnit, Math.min(img.naturalWidth / b[2], 4000 / b[2]));
	}
	const c = document.createElement("canvas");
	c.width = Math.max(1, Math.min(8000, Math.round(b[2] * pxPerUnit)));
	c.height = Math.max(1, Math.min(8000, Math.round(b[3] * pxPerUnit)));
	const ctx = c.getContext("2d");
	if (!ctx) return null;
	ctx.setTransform(c.width / b[2], 0, 0, c.height / b[3], -b[0] * (c.width / b[2]), -b[1] * (c.height / b[3]));
	drawObject(ctx, s, color, false);
	const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/png"));
	return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}
