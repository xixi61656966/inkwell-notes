/** Layout math for the PDF view. Pure module, unit tested. */

/** Writable margins around a PDF page, as fractions of the page size (each side). */
export const MARGIN_X = 0.5;
export const MARGIN_Y = 0.25;

/**
 * The writable area of a page in page points: with margins it starts left of
 * and above the page (negative origin) and is larger than the page.
 */
export function writableArea(
	pageW: number,
	pageH: number,
	margins: boolean,
): { ox: number; oy: number; w: number; h: number } {
	if (!margins) return { ox: 0, oy: 0, w: pageW, h: pageH };
	return {
		ox: -MARGIN_X * pageW,
		oy: -MARGIN_Y * pageH,
		w: pageW * (1 + 2 * MARGIN_X),
		h: pageH * (1 + 2 * MARGIN_Y),
	};
}

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;
export const ZOOM_STEPS: readonly number[] = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4];

export function clampZoom(z: number): number {
	if (!Number.isFinite(z)) return 1;
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** Next zoom step up (+1) or down (-1) from the current zoom. */
export function stepZoom(current: number, direction: 1 | -1): number {
	if (direction > 0) return ZOOM_STEPS.find((s) => s > current + 1e-6) ?? MAX_ZOOM;
	for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < current - 1e-6) return ZOOM_STEPS[i];
	return MIN_ZOOM;
}

/** CSS pixels per PDF point so the widest page fills `available` pixels at zoom 1. */
export function fitScale(available: number, widestPagePt: number): number {
	if (!(available > 0) || !(widestPagePt > 0)) return 1;
	return available / widestPagePt;
}

/**
 * Index of the page that occupies the middle of the viewport.
 * `tops`/`heights` are page positions in the scroll content; `center` is scrollTop + clientHeight/2.
 */
export function currentPageIndex(tops: readonly number[], heights: readonly number[], center: number): number {
	if (tops.length === 0) return 0;
	let best = 0;
	let bestDist = Infinity;
	for (let i = 0; i < tops.length; i++) {
		const top = tops[i];
		const bottom = top + heights[i];
		if (center >= top && center <= bottom) return i;
		const d = Math.min(Math.abs(center - top), Math.abs(center - bottom));
		if (d < bestDist) {
			bestDist = d;
			best = i;
		}
	}
	return best;
}
