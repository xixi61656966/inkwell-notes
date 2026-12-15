import { Component, setIcon } from "obsidian";
import {
	InkPoint,
	normalizePressure,
	rectsHit,
	SIM_START_PRESSURE,
	smoothInput,
	speedPressure,
	strokeOutline,
	strokesHitAlong,
	taperEnd,
} from "../geometry";
import type { Op } from "../history";
import { recognizeShape } from "../shapes";
import { MultiTapDetector } from "../gestures";
import { Paper, paperGuides, paperIsDark } from "../paper";
import { t } from "../i18n";
import {
	Bounds,
	cloneStrokes,
	cornerScale,
	IDENTITY,
	inkClipboard,
	isIdentity,
	selectionBounds,
	setInkClipboard,
	strokesInLasso,
	Transform,
	transformStroke,
} from "../lasso";
import { InputRouter, PointerAction } from "../input";
import { DEFAULT_MARK_COLOR, markFillOpacity } from "../marks";
import { highlighterAlpha } from "../tools";
import { compareStrokes, MarkStyle, newStrokeId, PageInk, roundPoints, Stroke } from "../model";
import {
	createImageObject,
	createTextObject,
	imageBox,
	objectAt,
	retextObject,
	TEXT_FONT_FAMILY,
	TEXT_LINE_HEIGHT,
	textObjectAt,
	widestLine,
	wrapText,
} from "../objects";
import { eraseFromStroke } from "../partialErase";
import { AUTO_COLOR } from "../palette";
import type { InkToolbar } from "./InkToolbar";
import { drawObject, onImageLoad, textMeasurer } from "./objectRender";

/** What a layer needs from the view that owns it. */
export interface InkLayerHost {
	readonly router: InputRouter;
	readonly toolbar: InkToolbar;
	inputMode(): "pen-only" | "all";
	eraserRadius(): number;
	/** False while the file is loading or unreadable. */
	canEdit(): boolean;
	/** A stroke was finished. The host stores it and calls `layer.acceptStroke`. */
	onStroke(layer: InkLayer, stroke: Stroke): void;
	/** The eraser touched these strokes. The host removes them and calls `layer.setInk`. */
	onErase(layer: InkLayer, strokes: Stroke[]): void;
	/** An eraser gesture ended; `erased` is everything it removed. */
	onEraseEnd(layer: InkLayer, erased: Stroke[]): void;
	/** Element a finger drag should scroll. */
	scroller(): HTMLElement | null;
	/**
	 * Text tool drag (PDF only). `start` and `move` should update the preview with
	 * `layer.setPreview`; `end` creates the highlight. `moved` is false for a tap.
	 */
	onTextSelect?(
		layer: InkLayer,
		phase: "start" | "move" | "end",
		x: number,
		y: number,
		info: { clientX: number; clientY: number; moved: boolean },
	): void;
	/** Mouse hovering (no button pressed) at (x, y) in logical units, or null when it leaves. */
	onHover?(layer: InkLayer, x: number | null, y: number | null): void;
	/**
	 * Applies an edit made on this layer (lasso move, recolor, paste, delete...):
	 * the host stores it, records it for undo, saves, and returns the new ink.
	 */
	applyEdit(layer: InkLayer, op: Op): PageInk;
	/** Positioned element over the surface where floating controls (the lasso bar) go. */
	floatingContainer(): HTMLElement;
	/** Whether pausing at the end of a stroke turns it into a clean shape. */
	snapShapes(): boolean;
	/** Whether two- and three-finger taps undo and redo. */
	tapGestures(): boolean;
	/** Pans the view by a finger drag (CSS px). Without it the scroller is scrolled. */
	panBy?(dx: number, dy: number): void;
	undo(): void;
	redo(): void;
}

/** Bitmap limits per canvas (browsers refuse larger ones; tablets run out of memory sooner). */
const MAX_CANVAS_PIXELS = 24_000_000;
const MAX_CANVAS_SIDE = 16_000;

/** How long the pen must rest at the end of a stroke before it snaps to a shape. */
const SNAP_HOLD_MS = 500;
/** Movement (CSS px) that still counts as resting. */
const SNAP_HOLD_SLOP = 4;

interface ActivePointer {
	action: PointerAction | "select" | "lasso" | "type";
	touch: boolean;
	startX: number;
	startY: number;
	moved: boolean;
	lastX: number;
	lastY: number;
	lastClientX: number;
	lastClientY: number;
}

const EMPTY: PageInk = { strokes: [], deleted: [] };

/** Images go under everything; text marks and see-through strokes next; then ink and text boxes. */
function drawOrder(strokes: readonly Stroke[]): Stroke[] {
	const images: Stroke[] = [];
	const under: Stroke[] = [];
	const top: Stroke[] = [];
	for (const s of strokes) {
		if (s.object === "image") images.push(s);
		else if (s.rects !== undefined || s.opacity !== undefined) under.push(s);
		else top.push(s);
	}
	return [...images, ...under, ...top];
}

/** A text box being typed or edited. */
interface TextEditor {
	el: HTMLTextAreaElement;
	/** The text box being edited, or null for a new one. */
	target: Stroke | null;
	x: number;
	y: number;
	size: number;
	color: string;
	/** Wrap width (logical units). */
	maxWidth: number;
}

/**
 * One drawable surface: a canvas showing a set of strokes in its own logical
 * coordinates (1000 units wide for a Markdown canvas, PDF points for a page).
 *
 * Finished strokes are drawn once onto an offscreen "base" canvas; each frame
 * copies the base and draws only the stroke in progress on top.
 */
export class InkLayer extends Component {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;
	private readonly base: HTMLCanvasElement;
	private readonly baseCtx: CanvasRenderingContext2D;
	private readonly pathCache = new Map<string, Path2D>();
	private ink: PageInk = EMPTY;
	private frame: number | null = null;
	private autoColor = "#222";
	private scale = 1;
	private dpr = 1;
	private cssWidth = 0;
	/** Fluid layers fill their parent (CSS 100%) instead of setting a pixel size. */
	private fluid = false;
	private originX = 0;
	private originY = 0;

	private readonly active = new Map<number, ActivePointer>();
	private drawing: {
		pointerId: number;
		stroke: Stroke;
		last: InkPoint;
		lastRaw: InkPoint;
		constantPressure: boolean;
		/** Became a clean shape after the pen rested; further movement is ignored. */
		snapped: boolean;
		/** Where the pen started resting (CSS px), for hold-to-snap. */
		holdX: number;
		holdY: number;
		/** Mouse or finger: pressure is simulated from speed (and the end tapered). */
		simulated: boolean;
		simP: number;
		lastTime: number;
	} | null = null;
	private holdTimer: number | null = null;
	private erased: Stroke[] = [];
	/** Two-finger tap = undo, three = redo. */
	private readonly taps = new MultiTapDetector();
	/** A partial-erase gesture: strokes it cut (as stored by the host) and the pieces now shown. */
	private partial: { originals: Map<string, Stroke>; pieces: Map<string, Stroke> } | null = null;
	/** Live text selection shown while dragging with the text tool. */
	private preview: { rects: number[]; color: string; style: MarkStyle } | null = null;
	/** A mark drawn with an outline (hovered, or open in the editor). */
	private emphasis: string | null = null;
	/** Eraser ring position (logical units) while hovering or erasing with the eraser. */
	private ring: { x: number; y: number } | null = null;
	/** Background paper (canvases only). */
	private paper: Paper | null = null;
	/** Text box being typed on this layer. */
	private editor: TextEditor | null = null;
	/** Whether this layer is multiplied with what is under it (PDF pages): fills can be strong. */
	private multiply = false;
	/** PDF pages: the page's right edge (logical units), where marks with notes show a colored pin. */
	private pinEdge: number | null = null;
	/** The layer (in any view) whose text editor is open; only one at a time. */
	private static editing: InkLayer | null = null;

	// Lasso
	private lassoPath: number[] | null = null;
	private readonly selected = new Set<string>();
	private selBounds: Bounds | null = null;
	private selDrag: { pointerId: number; mode: "move" | "scale"; sx: number; sy: number; t: Transform } | null = null;
	private bar: HTMLElement | null = null;
	/** Where a tap without a selection happened (to paste there). */
	private pasteAt: { x: number; y: number } | null = null;

	constructor(
		parent: HTMLElement,
		private readonly host: InkLayerHost,
		private logicalWidth: number,
		private logicalHeight: number,
		/** Multiplies tool widths and the eraser size (toolbar sizes assume a 1000-wide surface). */
		private readonly widthScale = 1,
		cls = "inkwell-canvas",
	) {
		super();
		this.canvas = parent.createEl("canvas", { cls });
		this.base = parent.ownerDocument.createElement("canvas");
		const ctx = this.canvas.getContext("2d");
		const baseCtx = this.base.getContext("2d");
		if (!ctx || !baseCtx) throw new Error("Canvas 2D context is not available");
		this.ctx = ctx;
		this.baseCtx = baseCtx;
	}

	onload(): void {
		const c = this.canvas;
		for (const type of ["touchstart", "touchmove"] as const) {
			this.registerDomEvent(c, type, (e) => e.stopPropagation(), { passive: true });
		}
		this.registerDomEvent(c, "contextmenu", (e) => e.preventDefault());
		this.registerDomEvent(c, "pointerdown", (e) => this.onPointerDown(e));
		this.registerDomEvent(c, "pointermove", (e) => this.onPointerMove(e));
		this.registerDomEvent(c, "pointerup", (e) => this.onPointerEnd(e));
		this.registerDomEvent(c, "pointercancel", (e) => this.onPointerEnd(e));
		this.registerDomEvent(c, "pointerleave", (e) => {
			if (e.pointerType === "mouse") this.host.onHover?.(this, null, null);
			this.updateRing(null);
		});
		// Leaving the lasso tool drops the selection; leaving the eraser hides its ring.
		this.register(
			this.host.toolbar.onToolChange((tool) => {
				if (tool !== "lasso") this.clearSelection();
				if (tool !== "eraser") this.updateRing(null);
				if (tool !== "type") this.commitText();
			}),
		);
		// Repaint when a picture on this surface finishes loading.
		this.register(
			onImageLoad((src) => {
				if (this.ink.strokes.some((s) => s.src === src)) this.redraw();
			}),
		);
		this.registerDomEvent(c.ownerDocument, "keydown", (e) => {
			if (this.selected.size === 0 && !this.bar) return;
			const t = e.target as HTMLElement | null;
			if (t && (t.matches("input, textarea") || t.isContentEditable)) return;
			if (e.key === "Escape") {
				this.clearSelection();
			} else if ((e.key === "Delete" || e.key === "Backspace") && this.selected.size) {
				this.deleteSelection();
			} else {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
		});
	}

	onunload(): void {
		this.clearHold();
		this.removeBar();
		try {
			this.commitText();
		} catch {
			// The view is closing; nothing more to do.
		}
		if (this.frame !== null) window.cancelAnimationFrame(this.frame);
		this.frame = null;
		// Release bitmap memory right away (matters for long PDFs).
		this.canvas.width = this.canvas.height = 0;
		this.base.width = this.base.height = 0;
		this.canvas.remove();
	}

	// ----- State from the host -----

	getInk(): PageInk {
		return this.ink;
	}

	setInk(ink: PageInk, repaint = true): void {
		this.ink = ink;
		// Keep only selected strokes that still exist (undo, sync or the eraser may remove them).
		if (this.selected.size) {
			const live = new Set(ink.strokes.map((s) => s.id));
			for (const id of [...this.selected]) if (!live.has(id)) this.selected.delete(id);
			this.selBounds = selectionBounds(this.selectedStrokes());
			if (this.selected.size === 0) this.removeBar();
			else if (!this.selDrag) this.showBar();
		}
		if (repaint) this.redraw();
	}

	/** Stores the result of `onStroke` and paints the new strokes. */
	acceptStroke(ink: PageInk, added: Stroke[]): void {
		this.ink = ink;
		// Marks, see-through strokes and objects are not simply drawn on top, so they need a full repaint.
		if (added.some((s) => s.opacity !== undefined || s.rects !== undefined || s.object !== undefined)) {
			this.redraw();
			return;
		}
		this.applyTransform(this.baseCtx);
		for (const s of added) this.fillStroke(this.baseCtx, s, true);
		this.present();
	}

	/**
	 * Makes the canvas always fill its parent with CSS percentages. Used inside
	 * Obsidian's PDF reader, whose pages are resized and transformed live while
	 * zooming; `layout` then only sets the bitmap resolution.
	 */
	setFluid(fluid: boolean): void {
		this.fluid = fluid;
		if (fluid) {
			this.canvas.style.width = "100%";
			this.canvas.style.height = "100%";
		}
	}

	/** Converts a window point to this layer's logical coordinates. */
	clientToLogical(clientX: number, clientY: number): { x: number; y: number } {
		const rect = this.canvas.getBoundingClientRect();
		const sx = rect.width > 0 ? this.logicalWidth / rect.width : 1;
		const sy = rect.height > 0 ? this.logicalHeight / rect.height : sx;
		return { x: this.originX + (clientX - rect.left) * sx, y: this.originY + (clientY - rect.top) * sy };
	}

	/**
	 * Logical coordinate shown at the canvas's top-left corner. PDF pages with
	 * writable margins start left of and above the page (negative coordinates).
	 */
	setOrigin(x: number, y: number): void {
		this.originX = x;
		this.originY = y;
	}

	/** Changes the logical size; call `layout` afterwards to apply it. */
	setLogicalSize(width: number, height: number): void {
		this.logicalWidth = width;
		this.logicalHeight = height;
	}

	/** CSS pixels per logical unit. */
	get pixelScale(): number {
		return this.scale;
	}

	/** CSS pixels per toolbar width unit (for the toolbar's thickness preview). */
	get previewScale(): number {
		return this.scale * this.widthScale;
	}

	isBusy(): boolean {
		return this.active.size > 0;
	}

	/** Sets the background paper (null for none). */
	setPaper(paper: Paper | null, repaint = true): void {
		this.paper = paper && (paper.kind !== "blank" || paper.color !== "transparent") ? paper : null;
		if (repaint) this.redraw();
	}

	/** Shows (or clears, with null) the selection rectangles of a text drag. */
	setPreview(rects: number[] | null, color = DEFAULT_MARK_COLOR, style: MarkStyle = "highlight"): void {
		this.preview = rects && rects.length ? { rects, color, style } : null;
		this.schedulePresent();
	}

	/** Outlines one mark (or none) to show it is hovered or being edited. */
	setEmphasis(id: string | null): void {
		if (this.emphasis === id) return;
		this.emphasis = id;
		this.schedulePresent();
	}

	/** Bounding box of a mark's first rectangle in CSS pixels relative to the canvas, if present. */
	markBox(id: string): { x: number; y: number; w: number; h: number } | null {
		const s = this.ink.strokes.find((m) => m.id === id);
		if (!s?.rects || s.rects.length < 4) return null;
		const k = this.scale;
		return {
			x: (s.rects[0] - this.originX) * k,
			y: (s.rects[1] - this.originY) * k,
			w: s.rects[2] * k,
			h: s.rects[3] * k,
		};
	}

	/** The topmost text highlight at (x, y) in logical units (or whose note pin is there), if any. */
	highlightAt(x: number, y: number): Stroke | null {
		const strokes = this.ink.strokes;
		for (let i = strokes.length - 1; i >= 0; i--) {
			const s = strokes[i];
			if (s.rects && rectsHit(s.rects, x, y, 1)) return s;
		}
		const edge = this.pinsShown ? this.pinEdge : null;
		if (edge !== null && x >= edge - PIN_HIT && x <= edge + 2) {
			for (let i = strokes.length - 1; i >= 0; i--) {
				const pin = notePin(strokes[i], edge);
				if (pin && y >= pin.y - 3 && y <= pin.y + pin.h + 3) return strokes[i];
			}
		}
		return null;
	}

	/**
	 * Shows a colored pin at the page's right edge (`edge`, logical units) beside
	 * every mark that has a note, so notes are noticed even without a side card.
	 */
	setNotePins(edge: number | null): void {
		if (this.pinEdge === edge) return;
		this.pinEdge = edge;
		this.redraw();
	}

	/** Hides or shows the note pins (they are only needed when there is no room for side cards). */
	showNotePins(shown: boolean): void {
		if (this.pinsShown === shown) return;
		this.pinsShown = shown;
		this.redraw();
	}

	private pinsShown = true;

	/** Sizes the canvas to `cssWidth` CSS pixels (height follows the logical aspect ratio) and repaints. */
	layout(cssWidth: number): void {
		if (cssWidth <= 0) return;
		this.cssWidth = cssWidth;
		this.scale = cssWidth / this.logicalWidth;
		const cssHeight = this.logicalHeight * this.scale;
		// Zoomed-in or very long surfaces would exceed what a canvas can hold
		// (and use a lot of memory): lower the resolution instead.
		this.dpr = Math.min(
			window.devicePixelRatio || 1,
			Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight)),
			MAX_CANVAS_SIDE / Math.max(1, cssWidth),
			MAX_CANVAS_SIDE / Math.max(1, cssHeight),
		);
		if (!this.fluid) {
			this.canvas.style.width = `${cssWidth}px`;
			this.canvas.style.height = `${cssHeight}px`;
		}
		const w = Math.max(1, Math.round(cssWidth * this.dpr));
		const h = Math.max(1, Math.round(cssHeight * this.dpr));
		for (const c of [this.canvas, this.base]) {
			if (c.width !== w) c.width = w;
			if (c.height !== h) c.height = h;
		}
		this.redraw();
		this.positionEditor();
	}

	// ----- Rendering -----

	private readThemeColor(): string {
		const v = getComputedStyle(this.canvas).getPropertyValue("--text-normal").trim();
		return v || "#222";
	}

	private applyTransform(ctx: CanvasRenderingContext2D): void {
		const k = this.dpr * this.scale;
		ctx.setTransform(k, 0, 0, k, -this.originX * k, -this.originY * k);
	}

	/** Repaints everything (after load, erase, undo, sync, resize or theme change). */
	redraw(): void {
		this.renderBase();
		this.present();
	}

	private renderBase(): void {
		const ctx = this.baseCtx;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.base.width, this.base.height);
		this.applyTransform(ctx);
		this.autoColor = this.readThemeColor();
		// Inside the PDF reader the layer is multiplied with the page (see styles.css).
		const holder = this.canvas.parentElement;
		this.multiply = holder ? getComputedStyle(holder).mixBlendMode === "multiply" : false;
		if (this.paper) this.drawPaper(ctx, this.paper);
		const live = new Set<string>();
		const editing = this.editor?.target?.id;
		// Selected strokes are drawn on top in present(), where they can move with the drag;
		// a text box being edited is shown by its editor.
		for (const s of drawOrder(this.ink.strokes)) {
			live.add(cacheKey(s));
			if (!this.selected.has(s.id) && s.id !== editing) this.fillStroke(ctx, s, true);
		}
		if (this.pinEdge !== null && this.pinsShown) this.drawNotePins(ctx, this.pinEdge);
		for (const key of [...this.pathCache.keys()]) if (!live.has(key)) this.pathCache.delete(key);
	}

	private present(): void {
		if (this.frame !== null) {
			window.cancelAnimationFrame(this.frame);
			this.frame = null;
		}
		const ctx = this.ctx;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		ctx.drawImage(this.base, 0, 0);
		if (this.selected.size) this.presentSelection(ctx);
		if (this.lassoPath && this.lassoPath.length >= 4) {
			this.applyTransform(ctx);
			const p = this.lassoPath;
			const k = this.scale || 1;
			ctx.save();
			ctx.beginPath();
			ctx.moveTo(p[0], p[1]);
			for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
			ctx.strokeStyle = this.accentColor();
			ctx.lineWidth = 1.5 / k;
			ctx.setLineDash([6 / k, 4 / k]);
			ctx.stroke();
			ctx.globalAlpha = 0.06;
			ctx.fillStyle = this.accentColor();
			ctx.fill();
			ctx.restore();
		}
		if (this.drawing) {
			this.applyTransform(ctx);
			this.fillStroke(ctx, this.drawing.stroke, false);
		}
		if (this.ring) {
			this.applyTransform(ctx);
			const k = this.scale || 1;
			const r = this.host.eraserRadius() * this.widthScale;
			ctx.save();
			ctx.beginPath();
			ctx.arc(this.ring.x, this.ring.y, r, 0, Math.PI * 2);
			ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
			ctx.fill();
			ctx.lineWidth = 1.5 / k;
			ctx.strokeStyle = "rgba(90, 90, 100, 0.85)";
			ctx.stroke();
			ctx.restore();
		}
		if (this.preview) {
			this.applyTransform(ctx);
			const p = this.preview;
			drawMark(ctx, p.rects, p.color === AUTO_COLOR ? this.autoColor : p.color, p.style, false, this.multiply);
		}
		if (this.emphasis) {
			const s = this.ink.strokes.find((m) => m.id === this.emphasis);
			if (s?.rects) {
				// A quiet sign of which mark the editor is working on: a faint wash on top.
				this.applyTransform(ctx);
				ctx.save();
				ctx.fillStyle = s.color === AUTO_COLOR ? this.autoColor : s.color;
				ctx.globalAlpha = 0.12;
				ctx.fill(rectsPath(s.rects));
				ctx.restore();
			}
		}
	}

	/**
	 * The whole surface as an image, `scale` pixels per logical unit, on its
	 * paper (white when the paper is transparent). Theme-colored ink is drawn
	 * dark on light paper and light on dark paper.
	 */
	renderImage(scale: number): HTMLCanvasElement {
		const c = this.canvas.ownerDocument.createElement("canvas");
		c.width = Math.max(1, Math.round(this.logicalWidth * scale));
		c.height = Math.max(1, Math.round(this.logicalHeight * scale));
		const ctx = c.getContext("2d");
		if (!ctx) return c;
		ctx.setTransform(scale, 0, 0, scale, -this.originX * scale, -this.originY * scale);
		const paper = this.paper;
		const dark = paper ? paperIsDark(paper) === true : false;
		ctx.fillStyle = paper && paper.color !== "transparent" ? paper.color : "#ffffff";
		ctx.fillRect(this.originX, this.originY, this.logicalWidth, this.logicalHeight);
		if (paper) this.drawPaper(ctx, paper, scale);
		const saved = this.autoColor;
		this.autoColor = dark ? "#ececec" : "#1e1e1e";
		for (const s of drawOrder(this.ink.strokes)) this.fillStroke(ctx, s, false);
		this.autoColor = saved;
		return c;
	}

	/** Paper color and its guides (lines, grid, dots, Cornell margins); `k` = pixels per unit. */
	private drawPaper(ctx: CanvasRenderingContext2D, p: Paper, k = this.scale || 1): void {
		const w = this.logicalWidth;
		const h = this.logicalHeight;
		ctx.save();
		if (p.color !== "transparent") {
			ctx.fillStyle = p.color;
			ctx.fillRect(0, 0, w, h);
		}
		const dark = paperIsDark(p) ?? isDarkTheme(this.canvas);
		const ink = dark ? "255, 255, 255" : "60, 90, 140";
		const g = paperGuides(p, w, h);
		const lines = (flat: number[], alpha: number, px: number) => {
			if (!flat.length) return;
			ctx.strokeStyle = `rgba(${ink}, ${alpha})`;
			ctx.lineWidth = px / k;
			ctx.beginPath();
			for (let i = 0; i + 3 < flat.length; i += 4) {
				ctx.moveTo(flat[i], flat[i + 1]);
				ctx.lineTo(flat[i + 2], flat[i + 3]);
			}
			ctx.stroke();
		};
		lines(g.lines, dark ? 0.14 : 0.22, 1);
		lines(g.strong, dark ? 0.3 : 0.42, 1.5);
		if (g.dots.length) {
			ctx.fillStyle = `rgba(${ink}, ${dark ? 0.3 : 0.38})`;
			const r = 1.4 / k;
			ctx.beginPath();
			for (let i = 0; i + 1 < g.dots.length; i += 2) {
				ctx.moveTo(g.dots[i] + r, g.dots[i + 1]);
				ctx.arc(g.dots[i], g.dots[i + 1], r, 0, Math.PI * 2);
			}
			ctx.fill();
		}
		ctx.restore();
	}

	private accentColor(): string {
		return getComputedStyle(this.canvas).getPropertyValue("--interactive-accent").trim() || "#7c5cff";
	}

	/** Selected strokes (moved/resized live while dragging), their box and the resize handle. */
	private presentSelection(ctx: CanvasRenderingContext2D): void {
		const t = this.selDrag?.t ?? IDENTITY;
		this.applyTransform(ctx);
		for (const s of this.selectedStrokes()) {
			this.fillStroke(ctx, isIdentity(t) ? s : transformStroke(s, t), isIdentity(t));
		}
		const b = this.selBounds;
		if (!b) return;
		const k = this.scale || 1;
		const pad = 6 / k;
		const x = t.ox + (b.x - t.ox) * t.scale + t.dx - pad;
		const y = t.oy + (b.y - t.oy) * t.scale + t.dy - pad;
		const w = b.w * t.scale + 2 * pad;
		const h = b.h * t.scale + 2 * pad;
		ctx.save();
		ctx.strokeStyle = this.accentColor();
		ctx.lineWidth = 1.5 / k;
		ctx.setLineDash([6 / k, 4 / k]);
		ctx.strokeRect(x, y, w, h);
		// Resize handle at the bottom-right corner.
		ctx.setLineDash([]);
		ctx.fillStyle = "#fff";
		ctx.beginPath();
		ctx.arc(x + w, y + h, 7 / k, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();
		ctx.restore();
	}

	private schedulePresent(): void {
		if (this.frame === null) {
			this.frame = window.requestAnimationFrame(() => {
				this.frame = null;
				this.present();
			});
		}
	}

	private fillStroke(ctx: CanvasRenderingContext2D, s: Stroke, cache: boolean): void {
		if (s.object) {
			drawObject(ctx, s, s.color === AUTO_COLOR ? this.autoColor : s.color);
			return;
		}
		if (s.rects) {
			const color = s.color === AUTO_COLOR ? this.autoColor : s.color;
			drawMark(ctx, s.rects, color, s.style ?? "highlight", Boolean(s.note || s.sideNote), this.multiply);
			return;
		}
		// Keyed by id and version: a stroke moved or resized with the lasso keeps its id.
		const key = cacheKey(s);
		let path = cache ? this.pathCache.get(key) : undefined;
		if (!path) {
			path = outlinePath(strokeOutline(s.points, s.width, 8, s.pen));
			if (cache) this.pathCache.set(key, path);
		}
		const color = s.color === AUTO_COLOR ? this.autoColor : s.color;
		if (s.pen === "pencil") {
			// Graphite: a slightly see-through fill with a fine grain.
			ctx.globalAlpha = (s.opacity ?? 1) * 0.9;
			ctx.fillStyle = this.grainPattern(ctx, color) ?? color;
		} else {
			ctx.fillStyle = color;
			ctx.globalAlpha = s.opacity === undefined ? 1 : highlighterAlpha(s.opacity, this.multiply);
		}
		ctx.fill(path);
		ctx.globalAlpha = 1;
	}

	/** Colored pins at the page edge for marks with notes (see setNotePins). */
	private drawNotePins(ctx: CanvasRenderingContext2D, edge: number): void {
		ctx.save();
		for (const s of this.ink.strokes) {
			const pin = notePin(s, edge);
			if (!pin) continue;
			ctx.fillStyle = s.color === AUTO_COLOR ? this.autoColor : s.color;
			ctx.beginPath();
			if (typeof ctx.roundRect === "function") ctx.roundRect(pin.x, pin.y, pin.w, pin.h, pin.w / 2);
			else ctx.rect(pin.x, pin.y, pin.w, pin.h);
			ctx.fill();
		}
		ctx.restore();
	}

	private readonly grains = new Map<string, CanvasPattern>();

	/** A small tile of the color with uneven transparency, repeated at screen-pixel scale. */
	private grainPattern(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | null {
		let pattern = this.grains.get(color);
		if (!pattern) {
			const tile = this.canvas.ownerDocument.createElement("canvas");
			tile.width = tile.height = 48;
			const t = tile.getContext("2d");
			if (!t) return null;
			t.fillStyle = color;
			t.fillRect(0, 0, 48, 48);
			const img = t.getImageData(0, 0, 48, 48);
			// Deterministic noise so the grain does not shimmer between repaints.
			let seed = 1234567;
			for (let i = 3; i < img.data.length; i += 4) {
				seed = (seed * 1103515245 + 12345) & 0x7fffffff;
				img.data[i] = Math.round(255 * (0.4 + 0.6 * (seed / 0x7fffffff)));
			}
			t.putImageData(img, 0, 0);
			const p = ctx.createPattern(tile, "repeat");
			if (!p) return null;
			pattern = p;
			this.grains.set(color, pattern);
		}
		const m = ctx.getTransform();
		pattern.setTransform(new DOMMatrix([1 / (m.a || 1), 0, 0, 1 / (m.d || 1), 0, 0]));
		return pattern;
	}

	// ----- Pointer input -----

	private toLogical(e: PointerEvent): { x: number; y: number } {
		return this.clientToLogical(e.clientX, e.clientY);
	}

	private onPointerDown(e: PointerEvent): void {
		if (!this.host.canEdit() || this.host.toolbar.tool === "read") return;
		const toolbar = this.host.toolbar;
		const router = this.host.router;
		router.mode = this.host.inputMode();
		let action: ActivePointer["action"] = router.onDown(
			{ pointerType: e.pointerType, button: e.button, buttons: e.buttons, timeStamp: e.timeStamp },
			toolbar.tool === "eraser" ? "eraser" : "pen",
		);
		toolbar.closePopover();
		// With the text tool, what would draw selects text instead (the pen's eraser end still erases).
		if (action === "draw" && toolbar.tool === "text") action = this.host.onTextSelect ? "select" : "ignore";
		if (action === "draw" && toolbar.tool === "lasso") action = "lasso";
		if (action === "draw" && toolbar.tool === "type") action = "type";
		// While typing, a tap anywhere else on the surface finishes the text box.
		if (InkLayer.editing && action !== "scroll" && action !== "ignore") {
			InkLayer.editing.commitText();
			e.preventDefault();
			return;
		}
		// Fingers (not a resting palm) feed the multi-finger tap detector.
		if (e.pointerType === "touch" && action !== "ignore") {
			if (this.host.tapGestures()) this.taps.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
			// A second finger makes this a gesture (tap, pinch), not writing.
			if (this.touchCount() > 0) {
				// More than one finger: this is a gesture, not writing. Drop a just-started touch stroke.
				const d = this.drawing;
				const first = d ? this.active.get(d.pointerId) : undefined;
				if (d && first && d.stroke.points.length <= 3 * 6) {
					this.drawing = null;
					first.action = "ignore";
					this.schedulePresent();
				}
				action = "ignore";
			}
		}
		// Only one pointer draws, erases or selects at a time.
		if (action !== "scroll" && action !== "ignore" && this.busyWithOther()) action = "ignore";

		const { x, y } = this.toLogical(e);
		this.active.set(e.pointerId, {
			action,
			touch: e.pointerType === "touch",
			startX: e.clientX,
			startY: e.clientY,
			moved: false,
			lastX: x,
			lastY: y,
			lastClientX: e.clientX,
			lastClientY: e.clientY,
		});
		e.preventDefault();
		if (action === "ignore") return;
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			// Not fatal: capture can fail for synthetic events.
		}

		if (action === "lasso") {
			this.lassoDown(e.pointerId, x, y);
		} else if (action === "type") {
			// Pressing on a text box may drag it; a tap edits it (on release).
			this.grabObject(e.pointerId, x, y, true);
		} else if (action === "select") {
			this.host.onTextSelect?.(this, "start", x, y, { clientX: e.clientX, clientY: e.clientY, moved: false });
		} else if (action === "draw") {
			const kind = toolbar.drawTool;
			const style = toolbar.strokeStyle(kind);
			const highlighter = kind === "highlighter";
			const simulated = !highlighter && e.pointerType !== "pen";
			const p = highlighter ? 0.5 : simulated ? SIM_START_PRESSURE : normalizePressure(e.pointerType, e.pressure);
			const first: InkPoint = { x, y, p };
			const stroke: Stroke = {
				id: newStrokeId(),
				color: style.color,
				width: style.width * this.widthScale,
				points: [x, y, p],
				createdAt: Date.now(),
			};
			if (style.opacity !== undefined) stroke.opacity = style.opacity;
			if (style.pen) stroke.pen = style.pen;
			this.drawing = {
				pointerId: e.pointerId,
				stroke,
				last: first,
				lastRaw: first,
				constantPressure: highlighter,
				snapped: false,
				holdX: e.clientX,
				holdY: e.clientY,
				simulated,
				simP: p,
				lastTime: e.timeStamp,
			};
			this.armHold();
			this.schedulePresent();
		} else if (action === "erase") {
			this.erased = [];
			this.partial = toolbar.eraserMode() === "partial" ? { originals: new Map(), pieces: new Map() } : null;
			this.eraseAlong(x, y, x, y);
		}
	}

	/** Fingers currently on the surface. */
	private touchCount(): number {
		let n = 0;
		for (const a of this.active.values()) if (a.touch) n++;
		return n;
	}

	/** True if another pointer is already drawing, erasing or selecting. */
	private busyWithOther(): boolean {
		if (this.drawing) return true;
		for (const a of this.active.values()) {
			if (a.action === "erase" || a.action === "select" || a.action === "lasso") return true;
		}
		return false;
	}

	/** Shows the eraser's size as a ring under a mouse or hovering stylus. */
	private updateRing(e: PointerEvent | null): void {
		const show = e !== null && e.pointerType !== "touch" && this.host.toolbar.tool === "eraser";
		const next = show && e ? this.toLogical(e) : null;
		if (!next && !this.ring) return;
		this.ring = next;
		this.canvas.toggleClass("is-eraser-cursor", next !== null);
		this.schedulePresent();
	}

	private onPointerMove(e: PointerEvent): void {
		if (e.pointerType === "touch") this.taps.move(e.pointerId, e.clientX, e.clientY);
		this.updateRing(e);
		const a = this.active.get(e.pointerId);
		if (!a) {
			if (e.pointerType === "mouse" && e.buttons === 0 && this.host.onHover) {
				const { x, y } = this.toLogical(e);
				this.host.onHover(this, x, y);
			}
			return;
		}
		e.preventDefault();
		if (Math.hypot(e.clientX - a.startX, e.clientY - a.startY) > 4) a.moved = true;
		if (a.action === "lasso" || (a.action === "type" && this.selDrag?.pointerId === e.pointerId)) {
			const { x, y } = this.toLogical(e);
			this.lassoMove(x, y);
			return;
		}
		if (a.action === "select") {
			const { x, y } = this.toLogical(e);
			this.host.onTextSelect?.(this, "move", x, y, { clientX: e.clientX, clientY: e.clientY, moved: a.moved });
			return;
		}
		if (a.action === "scroll") {
			const dx = e.clientX - a.lastClientX;
			const dy = e.clientY - a.lastClientY;
			// With two fingers down the view is being pinched, not dragged.
			if (this.touchCount() > 1) {
				// (positions still follow, so the drag continues smoothly afterwards)
			} else if (this.host.panBy) {
				this.host.panBy(dx, dy);
			} else {
				const scroller = this.host.scroller();
				if (scroller) {
					scroller.scrollTop -= dy;
					scroller.scrollLeft -= dx;
				}
			}
			a.lastClientX = e.clientX;
			a.lastClientY = e.clientY;
			return;
		}
		if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const d = this.drawing;
			if (d.snapped) return; // the shape is final; lifting the pen commits it
			// Moving on restarts the wait for a pause.
			if (Math.hypot(e.clientX - d.holdX, e.clientY - d.holdY) > SNAP_HOLD_SLOP) {
				d.holdX = e.clientX;
				d.holdY = e.clientY;
				this.armHold();
			}
			const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
			for (const ev of events.length ? events : [e]) {
				const { x, y } = this.toLogical(ev);
				let p: number;
				if (d.constantPressure) p = 0.5;
				else if (d.simulated) {
					const dist = Math.hypot(x - d.lastRaw.x, y - d.lastRaw.y) / this.widthScale;
					d.simP = speedPressure(d.simP, dist, ev.timeStamp - d.lastTime);
					d.lastTime = ev.timeStamp;
					p = d.simP;
				} else p = normalizePressure(e.pointerType, ev.pressure);
				const raw: InkPoint = { x, y, p };
				d.lastRaw = raw;
				const pt = smoothInput(d.last, raw);
				if (Math.hypot(pt.x - d.last.x, pt.y - d.last.y) < 0.25 * this.widthScale) continue;
				d.stroke.points.push(pt.x, pt.y, pt.p);
				d.last = pt;
			}
			this.schedulePresent();
			return;
		}
		if (a.action === "erase") {
			const { x, y } = this.toLogical(e);
			this.eraseAlong(a.lastX, a.lastY, x, y);
			a.lastX = x;
			a.lastY = y;
		}
	}

	private onPointerEnd(e: PointerEvent): void {
		const a = this.active.get(e.pointerId);
		this.host.router.onUp({ pointerType: e.pointerType, timeStamp: e.timeStamp });
		if (e.pointerType === "touch") {
			if (e.type === "pointercancel") {
				this.taps.cancel(e.pointerId);
			} else {
				const gesture = this.taps.up(e.pointerId, e.timeStamp);
				if (gesture === "undo") this.host.undo();
				else if (gesture === "redo") this.host.redo();
				if (gesture) this.flashGesture(gesture);
			}
		}
		if (!a) return;
		this.active.delete(e.pointerId);
		if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

		if (a.action === "lasso") {
			const { x, y } = this.toLogical(e);
			this.lassoUp(x, y, a.moved, e.type === "pointercancel");
		} else if (a.action === "type") {
			const { x, y } = this.toLogical(e);
			const cancelled = e.type === "pointercancel";
			const d = this.selDrag?.pointerId === e.pointerId ? this.selDrag : null;
			if (d) {
				// A text box was pressed: dragged → moved; tapped → edited below.
				this.selDrag = null;
				const moved = a.moved && !cancelled && !isIdentity(d.t);
				const before = this.selectedStrokes();
				this.clearSelection(!moved);
				if (moved) {
					this.commitEdit({ kind: "update", before, after: before.map((s) => transformStroke(s, d.t)) });
					return;
				}
			}
			if (!cancelled && !a.moved) this.typeAt(x, y);
		} else if (a.action === "select") {
			const { x, y } = this.toLogical(e);
			// A cancelled gesture (e.g. the system took over) only clears the preview.
			if (e.type === "pointercancel") this.setPreview(null);
			else this.host.onTextSelect?.(this, "end", x, y, { clientX: e.clientX, clientY: e.clientY, moved: a.moved });
		} else if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const d = this.drawing;
			this.clearHold();
			// Smoothing lags slightly behind the pen; finish where the pen actually lifted.
			if (!d.snapped && Math.hypot(d.lastRaw.x - d.last.x, d.lastRaw.y - d.last.y) > 0.5 * this.widthScale) {
				d.stroke.points.push(d.lastRaw.x, d.lastRaw.y, d.last.p);
			}
			// Without real pressure, let the stroke end thin, like a lifted pen (not for snapped shapes).
			const pts = d.simulated && !d.snapped ? taperEnd(d.stroke.points, 16 * this.widthScale) : d.stroke.points;
			const stroke = { ...d.stroke, points: roundPoints(pts) };
			this.drawing = null;
			this.host.onStroke(this, stroke);
		} else if (a.action === "erase") {
			const partial = this.partial;
			this.partial = null;
			if (partial) {
				// One undo step: remove the touched strokes, add what is left of them.
				if (partial.originals.size || partial.pieces.size) {
					this.commitEdit({
						kind: "batch",
						ops: [
							{ kind: "erase", strokes: [...partial.originals.values()] },
							{ kind: "add", strokes: [...partial.pieces.values()] },
						],
					});
				}
				return;
			}
			const erased = this.erased;
			this.erased = [];
			if (erased.length) this.host.onEraseEnd(this, erased);
		}
	}

	/** A short "Undo"/"Redo" label so a finger tap visibly did something. */
	private flashGesture(gesture: "undo" | "redo"): void {
		const container = this.host.floatingContainer();
		const el = container.createDiv({ cls: "inkwell-gesture-flash", text: t(gesture) });
		window.setTimeout(() => el.remove(), 700);
	}

	// ----- Text boxes and images -----

	/** Text tool tap: edit the text box under it, or start a new one there. */
	private typeAt(x: number, y: number): void {
		const hit = textObjectAt(this.ink.strokes, x, y);
		if (hit?.box) {
			this.openTextEditor(hit, hit.box[0], hit.box[1]);
			return;
		}
		const style = this.host.toolbar.textStyle();
		const size = style.size * this.widthScale;
		// The tap marks the middle of the first line.
		this.openTextEditor(null, x, y - (size * TEXT_LINE_HEIGHT) / 2);
	}

	private openTextEditor(target: Stroke | null, x: number, y: number): void {
		InkLayer.editing?.commitText();
		const parent = this.canvas.parentElement;
		if (!parent || !this.host.canEdit()) return;
		const style = this.host.toolbar.textStyle();
		const size = target?.fontSize ?? style.size * this.widthScale;
		const right = this.originX + this.logicalWidth - 8 * this.widthScale;
		const el = parent.createEl("textarea", { cls: "inkwell-text-editor" });
		el.value = target?.body ?? "";
		el.rows = 1;
		el.spellcheck = false;
		el.setAttribute("aria-label", t("textBox"));
		this.editor = {
			el,
			target,
			x,
			y,
			size,
			color: target?.color ?? style.color,
			maxWidth: target?.box ? target.box[2] : Math.max(size * 3, right - x),
		};
		InkLayer.editing = this;
		// Keep keys and edits to the box: the note editor or PDF reader underneath must not react.
		for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input", "paste", "copy", "cut"] as const) {
			el.addEventListener(type, (e) => e.stopPropagation());
		}
		el.addEventListener("pointerdown", (e) => e.stopPropagation());
		el.addEventListener("input", () => this.positionEditor());
		el.addEventListener("keydown", (e) => {
			if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
				e.preventDefault();
				this.commitText();
			}
		});
		el.addEventListener("blur", () => {
			if (this.editor?.el === el) this.commitText();
		});
		this.positionEditor();
		if (target) this.redraw(); // hide the stored text under the editor
		el.focus();
		el.setSelectionRange(el.value.length, el.value.length);
	}

	/** Places and sizes the text editor over the canvas (after typing, zoom or resize). */
	private positionEditor(): void {
		const ed = this.editor;
		if (!ed) return;
		const k = this.canvas.clientWidth / this.logicalWidth;
		if (!(k > 0)) return;
		const measure = textMeasurer(ed.size);
		const lines = wrapText(ed.el.value, ed.maxWidth, measure);
		const w = ed.target ? ed.maxWidth : Math.min(ed.maxWidth, Math.max(ed.size * 2, widestLine(lines, measure) + ed.size));
		const st = ed.el.style;
		st.left = `${this.canvas.offsetLeft + (ed.x - this.originX) * k}px`;
		st.top = `${this.canvas.offsetTop + (ed.y - this.originY) * k}px`;
		st.width = `${w * k + 2}px`;
		st.height = `${Math.max(1, lines.length) * ed.size * TEXT_LINE_HEIGHT * k}px`;
		st.fontSize = `${ed.size * k}px`;
		st.lineHeight = String(TEXT_LINE_HEIGHT);
		st.fontFamily = TEXT_FONT_FAMILY;
		st.color = ed.color === AUTO_COLOR ? this.autoColor : ed.color;
	}

	/** Finishes the open text box: adds, updates or (when emptied) removes it. */
	commitText(): void {
		const ed = this.editor;
		if (!ed) return;
		this.editor = null;
		if (InkLayer.editing === this) InkLayer.editing = null;
		const body = ed.el.value.replace(/\s+$/, "");
		ed.el.remove();
		const measure = textMeasurer(ed.size);
		const current = ed.target ? this.ink.strokes.find((s) => s.id === ed.target?.id) : undefined;
		if (current) {
			if (!body.trim()) this.commitEdit({ kind: "erase", strokes: [current] });
			else if (body !== current.body) {
				this.commitEdit({ kind: "update", before: [current], after: [retextObject(current, body, measure)] });
			} else this.redraw();
		} else if (body.trim() && this.host.canEdit()) {
			const s = createTextObject(body, ed.x, ed.y, ed.size, ed.color, ed.maxWidth, measure);
			this.commitEdit({ kind: "add", strokes: [s] });
		} else if (ed.target) {
			this.redraw();
		}
	}

	/**
	 * Places an image (vault path, natural size in pixels) in the middle of the
	 * visible part of this surface and selects it with the lasso, ready to move.
	 */
	insertImage(src: string, natW: number, natH: number): void {
		if (!this.host.canEdit()) return;
		const rect = this.canvas.getBoundingClientRect();
		const win = this.canvas.ownerDocument.defaultView;
		const view = this.host.scroller()?.getBoundingClientRect();
		const top = Math.max(rect.top, view?.top ?? 0, 0);
		const bottom = Math.min(rect.bottom, view?.bottom ?? Infinity, win?.innerHeight ?? Infinity);
		const a = this.clientToLogical(rect.left + rect.width / 2, bottom > top ? (top + bottom) / 2 : rect.top);
		const visibleH = bottom > top ? ((bottom - top) * this.logicalWidth) / Math.max(1, rect.width) : this.logicalHeight;
		// Natural size in CSS pixels, shown no larger than 60% of the width or 80% of what is visible.
		const k = rect.width > 0 ? this.logicalWidth / rect.width : 1;
		const box = imageBox(natW * k, natH * k, a.x, a.y, this.logicalWidth * 0.6, Math.max(40, visibleH * 0.8));
		box[1] = Math.max(this.originY, box[1]);
		const added = this.commitEdit({ kind: "add", strokes: [createImageObject(src, box)] });
		this.host.toolbar.selectTool("lasso");
		this.select(added);
	}

	// ----- Hold to snap a shape -----

	private armHold(): void {
		this.clearHold();
		if (!this.host.snapShapes()) return;
		this.holdTimer = window.setTimeout(() => {
			this.holdTimer = null;
			this.snapDrawing();
		}, SNAP_HOLD_MS);
	}

	private clearHold(): void {
		if (this.holdTimer !== null) window.clearTimeout(this.holdTimer);
		this.holdTimer = null;
	}

	/** The pen rested: replace the stroke in progress with the shape it looks like. */
	private snapDrawing(): void {
		const d = this.drawing;
		if (!d || d.snapped) return;
		const shape = recognizeShape(d.stroke.points);
		if (!shape) return;
		d.stroke.points = shape.points;
		d.snapped = true;
		// A short buzz on phones and tablets that support it.
		(navigator as Navigator & { vibrate?: (ms: number) => boolean }).vibrate?.(12);
		this.schedulePresent();
	}

	// ----- Lasso -----

	private selectedStrokes(): Stroke[] {
		return this.ink.strokes.filter((s) => this.selected.has(s.id));
	}

	/** Drops the lasso selection (and its bar). */
	clearSelection(repaint = true): void {
		this.pasteAt = null;
		this.removeBar();
		if (this.selected.size === 0 && !this.lassoPath) return;
		this.selected.clear();
		this.selBounds = null;
		this.lassoPath = null;
		if (repaint) this.redraw();
	}

	private select(ids: string[]): void {
		this.selected.clear();
		for (const id of ids) this.selected.add(id);
		this.selBounds = selectionBounds(this.selectedStrokes());
		this.redraw();
		this.showBar();
	}

	private lassoDown(pointerId: number, x: number, y: number): void {
		this.removeBar();
		this.pasteAt = null;
		const b = this.selBounds;
		if (b && this.selected.size) {
			const k = this.scale || 1;
			const pad = 6 / k;
			const hx = b.x + b.w + pad;
			const hy = b.y + b.h + pad;
			if (Math.hypot(x - hx, y - hy) <= 18 / k) {
				this.selDrag = { pointerId, mode: "scale", sx: x, sy: y, t: IDENTITY };
				return;
			}
			if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) {
				this.selDrag = { pointerId, mode: "move", sx: x, sy: y, t: IDENTITY };
				return;
			}
		}
		// Pressing on a picture or text box picks it up directly: drag to move, tap to select.
		if (this.grabObject(pointerId, x, y, false)) return;
		this.clearSelection();
		this.lassoPath = [x, y];
	}

	/**
	 * Selects the object under (x, y), if any, and starts moving it with this
	 * pointer. `textOnly` limits it to text boxes (the text tool).
	 */
	private grabObject(pointerId: number, x: number, y: number, textOnly: boolean): boolean {
		const obj = textOnly ? textObjectAt(this.ink.strokes, x, y) : objectAt(this.ink.strokes, x, y);
		if (!obj) return false;
		this.select([obj.id]);
		this.removeBar();
		this.selDrag = { pointerId, mode: "move", sx: x, sy: y, t: IDENTITY };
		return true;
	}

	private lassoMove(x: number, y: number): void {
		const d = this.selDrag;
		const b = this.selBounds;
		if (d && b) {
			d.t =
				d.mode === "move"
					? { dx: x - d.sx, dy: y - d.sy, scale: 1, ox: 0, oy: 0 }
					: { dx: 0, dy: 0, scale: cornerScale(b, x - d.sx, y - d.sy), ox: b.x, oy: b.y };
			this.schedulePresent();
			return;
		}
		const p = this.lassoPath;
		if (!p) return;
		const n = p.length;
		if (Math.hypot(x - p[n - 2], y - p[n - 1]) >= 2 / (this.scale || 1)) {
			p.push(x, y);
			this.schedulePresent();
		}
	}

	private lassoUp(x: number, y: number, moved: boolean, cancelled: boolean): void {
		const d = this.selDrag;
		if (d) {
			this.selDrag = null;
			if (!cancelled && !isIdentity(d.t)) {
				const before = this.selectedStrokes();
				this.commitEdit({ kind: "update", before, after: before.map((s) => transformStroke(s, d.t)) });
			} else {
				this.schedulePresent();
			}
			this.showBar();
			return;
		}
		const path = this.lassoPath;
		this.lassoPath = null;
		if (cancelled || !path) {
			this.schedulePresent();
			return;
		}
		if (!moved || path.length < 6) {
			// A tap: offer to paste here if something was copied.
			this.schedulePresent();
			if (inkClipboard().length) {
				this.pasteAt = { x, y };
				this.showBar();
			}
			return;
		}
		const picked = strokesInLasso(this.ink.strokes, path);
		if (picked.length === 0) {
			this.schedulePresent();
			return;
		}
		this.select(picked.map((s) => s.id));
	}

	/** Hands an edit to the host and shows the result; returns ids that are new. */
	private commitEdit(op: Op): string[] {
		const before = new Set(this.ink.strokes.map((s) => s.id));
		const ink = this.host.applyEdit(this, op);
		this.setInk(ink);
		return ink.strokes.filter((s) => !before.has(s.id)).map((s) => s.id);
	}

	private recolorSelection(color: string): void {
		const before = this.selectedStrokes();
		if (!before.length) return;
		this.commitEdit({ kind: "update", before, after: before.map((s) => ({ ...s, color })) });
	}

	private duplicateSelection(): void {
		const strokes = this.selectedStrokes();
		if (!strokes.length) return;
		const off = 20 * this.widthScale;
		const added = this.commitEdit({ kind: "add", strokes: cloneStrokes(strokes, off, off) });
		this.select(added);
	}

	private copySelection(): void {
		setInkClipboard(this.selectedStrokes());
		this.showBar();
	}

	private deleteSelection(): void {
		const strokes = this.selectedStrokes();
		if (!strokes.length) return;
		this.selected.clear();
		this.selBounds = null;
		this.removeBar();
		this.commitEdit({ kind: "erase", strokes });
	}

	private paste(): void {
		const at = this.pasteAt;
		const clip = inkClipboard();
		this.pasteAt = null;
		if (!at || !clip.length) return;
		const added = this.commitEdit({ kind: "add", strokes: cloneStrokes(clip, at.x, at.y) });
		this.select(added);
	}

	/** Floating bar under the selection (or at the tap point, to paste). */
	private showBar(): void {
		this.removeBar();
		if (this.host.toolbar.tool !== "lasso") return;
		const hasSelection = this.selected.size > 0 && this.selBounds !== null;
		if (!hasSelection && !this.pasteAt) return;
		const container = this.host.floatingContainer();
		const bar = container.createDiv({ cls: "inkwell-lasso-bar", attr: { role: "toolbar" } });
		const button = (icon: string, label: string, onClick: () => void) => {
			const b = bar.createEl("button", { cls: "inkwell-lasso-button clickable-icon", attr: { "aria-label": label } });
			setIcon(b, icon);
			b.addEventListener("click", (e) => {
				e.preventDefault();
				onClick();
			});
		};
		if (hasSelection) {
			for (const c of this.host.toolbar.paletteColors().slice(0, 8)) {
				const sw = bar.createEl("button", { cls: "inkwell-swatch", attr: { "aria-label": c } });
				const dot = sw.createSpan({ cls: "inkwell-swatch-dot" });
				if (c !== AUTO_COLOR) dot.style.setProperty("--inkwell-swatch", c);
				sw.addEventListener("click", () => this.recolorSelection(c));
			}
			bar.createDiv({ cls: "inkwell-sep" });
			const only = this.selected.size === 1 ? this.selectedStrokes()[0] : undefined;
			if (only?.object === "text" && only.box) {
				const box = only.box;
				button("type", t("editText"), () => {
					this.host.toolbar.selectTool("type"); // also drops the selection
					this.openTextEditor(only, box[0], box[1]);
				});
			}
			button("copy-plus", t("lassoDuplicate"), () => this.duplicateSelection());
			button("copy", t("lassoCopy"), () => this.copySelection());
			button("scissors", t("lassoCut"), () => {
				this.copySelection();
				this.deleteSelection();
			});
			button("trash-2", t("lassoDelete"), () => this.deleteSelection());
		} else {
			button("clipboard-paste", t("lassoPaste"), () => this.paste());
		}
		// Keep taps on the bar from reaching the page or the editor underneath.
		bar.addEventListener("pointerdown", (e) => e.stopPropagation());
		this.bar = bar;

		// Place it under the selection (or above, near the bottom), inside the container.
		const rect = this.canvas.getBoundingClientRect();
		const k = rect.width / this.logicalWidth;
		const c = container.getBoundingClientRect();
		let ax: number;
		let top: number;
		let bottom: number;
		const ox = this.originX;
		const oy = this.originY;
		if (hasSelection && this.selBounds) {
			const b = this.selBounds;
			ax = rect.left + (b.x - ox + b.w / 2) * k;
			top = rect.top + (b.y - oy) * k - 10;
			bottom = rect.top + (b.y - oy + b.h) * k + 14;
		} else {
			const p = this.pasteAt as { x: number; y: number };
			ax = rect.left + (p.x - ox) * k;
			top = rect.top + (p.y - oy) * k - 10;
			bottom = rect.top + (p.y - oy) * k + 10;
		}
		const w = bar.offsetWidth;
		const h = bar.offsetHeight;
		const below = bottom - c.top;
		const y = below + h < c.height - 8 ? below : top - c.top - h;
		bar.style.left = `${Math.max(4, Math.min(ax - c.left - w / 2, c.width - w - 4))}px`;
		bar.style.top = `${Math.max(4, y)}px`;
	}

	private removeBar(): void {
		this.bar?.remove();
		this.bar = null;
	}

	private eraseAlong(x0: number, y0: number, x1: number, y1: number): void {
		const radius = this.host.eraserRadius() * this.widthScale;
		const partial = this.partial;
		if (partial) {
			// Cut the touched strokes locally; the host gets the result when the gesture ends.
			let changed = false;
			const next: Stroke[] = [];
			for (const s of this.ink.strokes) {
				const left = eraseFromStroke(s, x0, y0, x1, y1, radius);
				if (left === null) {
					next.push(s);
					continue;
				}
				changed = true;
				if (partial.pieces.has(s.id)) partial.pieces.delete(s.id);
				else partial.originals.set(s.id, s);
				for (const p of left) {
					partial.pieces.set(p.id, p);
					next.push(p);
				}
			}
			if (changed) this.setInk({ strokes: next.sort(compareStrokes), deleted: this.ink.deleted });
			return;
		}
		const ids = strokesHitAlong(this.ink.strokes, x0, y0, x1, y1, radius);
		if (ids.length === 0) return;
		const hit = new Set(ids);
		const strokes = this.ink.strokes.filter((s) => hit.has(s.id));
		this.erased.push(...strokes);
		this.host.onErase(this, strokes);
	}
}

/**
 * Draws a text mark (one rectangle per line) in one of the seven styles.
 * `annotated` adds a small dot at the end when the mark carries a note.
 */
function drawMark(
	ctx: CanvasRenderingContext2D,
	rects: readonly number[],
	color: string,
	style: MarkStyle,
	annotated: boolean,
	multiply: boolean,
): void {
	ctx.save();
	ctx.fillStyle = color;
	ctx.strokeStyle = color;
	const fill = markFillOpacity(style, multiply);
	if (style === "highlight" || style === "comment") {
		ctx.globalAlpha = fill;
		ctx.fill(rectsPath(rects));
		ctx.globalAlpha = 1;
	}
	for (let i = 0; i + 3 < rects.length; i += 4) {
		const [x, y, w, h] = [rects[i], rects[i + 1], rects[i + 2], rects[i + 3]];
		const t = Math.max(0.8, h * 0.08);
		ctx.lineWidth = t;
		ctx.setLineDash([]);
		ctx.lineCap = "butt";
		switch (style) {
			case "underline":
			case "dashed":
			case "dotted": {
				if (style === "dashed") ctx.setLineDash([t * 4, t * 2.5]);
				if (style === "dotted") {
					ctx.lineCap = "round";
					ctx.setLineDash([0.01, t * 2.2]);
				}
				const ly = y + h - t * 0.8;
				ctx.beginPath();
				ctx.moveTo(x, ly);
				ctx.lineTo(x + w, ly);
				ctx.stroke();
				break;
			}
			case "strike": {
				const ly = y + h * 0.52;
				ctx.beginPath();
				ctx.moveTo(x, ly);
				ctx.lineTo(x + w, ly);
				ctx.stroke();
				break;
			}
			case "box":
				ctx.strokeRect(x - t / 2, y - t / 2, w + t, h + t);
				break;
			case "comment": {
				// A small folded-corner tab at the end of the last line.
				if (i + 4 >= rects.length) {
					const s = Math.min(h * 0.55, 8);
					ctx.beginPath();
					ctx.moveTo(x + w, y);
					ctx.lineTo(x + w + s, y);
					ctx.lineTo(x + w, y + s);
					ctx.closePath();
					ctx.fill();
				}
				break;
			}
			default:
				break;
		}
	}
	if (annotated && rects.length >= 4) {
		// A dot after the last line: this mark has a note.
		const n = rects.length - 4;
		const r = Math.max(1.5, rects[n + 3] * 0.16);
		ctx.beginPath();
		ctx.arc(rects[n] + rects[n + 2] + r * 1.6, rects[n + 1] + r, r, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.restore();
}

/** Width of the note pin and how far from the page edge it sits (logical units = PDF points). */
const PIN_W = 4;
const PIN_INSET = 4;
/** How far in from the page edge a pointer still hits a pin. */
const PIN_HIT = 16;

/** Where a mark's note pin goes at the page edge, or null when the mark has no note. */
function notePin(s: Stroke, edge: number): { x: number; y: number; w: number; h: number } | null {
	const r = s.rects;
	if (!r || r.length < 4 || !(s.note || s.sideNote)) return null;
	let top = Infinity;
	let bottom = -Infinity;
	for (let i = 0; i + 3 < r.length; i += 4) {
		top = Math.min(top, r[i + 1]);
		bottom = Math.max(bottom, r[i + 1] + r[i + 3]);
	}
	const h = Math.max(10, bottom - top);
	return { x: edge - PIN_INSET - PIN_W, y: (top + bottom) / 2 - h / 2, w: PIN_W, h };
}

/** Rectangles (flat x, y, w, h) as one path, with slightly rounded corners. */
function rectsPath(rects: readonly number[]): Path2D {
	const path = new Path2D();
	for (let i = 0; i + 3 < rects.length; i += 4) {
		const [x, y, w, h] = [rects[i], rects[i + 1], rects[i + 2], rects[i + 3]];
		if (typeof path.roundRect === "function") path.roundRect(x, y, w, h, Math.min(h * 0.15, 3));
		else path.rect(x, y, w, h);
	}
	return path;
}

/** A closed, smoothed path through an outline polygon (quadratic curves between edge midpoints). */
function outlinePath(outline: number[]): Path2D {
	const path = new Path2D();
	const m = outline.length / 2;
	if (m < 3) return path;
	const px = (i: number) => outline[2 * (i % m)];
	const py = (i: number) => outline[2 * (i % m) + 1];
	path.moveTo((px(m - 1) + px(0)) / 2, (py(m - 1) + py(0)) / 2);
	for (let i = 0; i < m; i++) {
		path.quadraticCurveTo(px(i), py(i), (px(i) + px(i + 1)) / 2, (py(i) + py(i + 1)) / 2);
	}
	path.closePath();
	return path;
}

/** Cache key for a stroke's outline: its id and version (edits keep the id). */
function cacheKey(s: Stroke): string {
	return `${s.id}@${s.updatedAt ?? 0}`;
}

function isDarkTheme(el: HTMLElement): boolean {
	return el.ownerDocument.body.classList.contains("theme-dark");
}

/** Nearest ancestor that scrolls vertically (for example the note's scroll container). */
export function findScroller(el: HTMLElement): HTMLElement | null {
	let node: HTMLElement | null = el.parentElement;
	while (node) {
		const style = getComputedStyle(node);
		if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
			return node;
		}
		node = node.parentElement;
	}
	return null;
}
