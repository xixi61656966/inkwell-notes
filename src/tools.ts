/** Writing tools and their presets. Pure module, unit tested. */

export type DrawTool = "pen" | "highlighter";
/**
 * "text" marks PDF text; "type" places typed text boxes; "read" leaves the page
 * alone (PDF reader: select text, follow links, scroll) and is only offered on PDFs.
 */
export type Tool = DrawTool | "text" | "type" | "eraser" | "lasso" | "read";

/** Width presets in logical units (canvas width 1000), thinnest first. */
export const WIDTH_PRESETS: Record<DrawTool, readonly number[]> = {
	pen: [1.5, 2.5, 4, 6, 9],
	highlighter: [10, 16, 24, 32, 44],
};

export const HIGHLIGHTER_OPACITY = 0.35;

/**
 * How strongly a highlighter stroke (stored opacity `opacity`) is drawn.
 * Multiplied with a PDF page it can be strong, since printed text stays black;
 * on a canvas it is drawn under the ink, a little stronger than stored.
 */
export function highlighterAlpha(opacity: number, multiply: boolean): number {
	return Math.min(1, opacity * (multiply ? 2.3 : 1.45));
}
export const DEFAULT_HIGHLIGHTER_COLOR = "#ffb300";

/** Index of the preset closest to `width`. */
export function nearestPreset(tool: DrawTool, width: number): number {
	const presets = WIDTH_PRESETS[tool];
	let best = 0;
	for (let i = 1; i < presets.length; i++) {
		if (Math.abs(presets[i] - width) < Math.abs(presets[best] - width)) best = i;
	}
	return best;
}

/** On-screen thickness (CSS px) for a width preview, kept within a readable range. */
export function previewThickness(width: number, scale: number, max = 12): number {
	return Math.min(max, Math.max(1.5, width * scale));
}
