import { App, MarkdownRenderChild, Notice, setIcon } from "obsidian";
import { contentBottom, InkPoint, normalizePressure, smoothInput, strokeOutline, strokesHitAlong } from "./geometry";
import { addStrokes, eraseStrokes, History } from "./history";
import { t } from "./i18n";
import { InputRouter, PointerAction } from "./input";
import { AUTO_COLOR, isHexColor } from "./palette";
import {
	clampHeight,
	createDoc,
	InkDoc,
	InkFormatError,
	LOGICAL_WIDTH,
	mergeDocs,
	newStrokeId,
	roundPoints,
	sameContent,
	Stroke,
	withHeight,
} from "./model";
import type { InkwellSettings } from "./settings";
import type { InkStore } from "./store";

export interface CanvasHost {
	app: App;
	settings: InkwellSettings;
	store: InkStore;
	/** Last pen color picked in any canvas; new canvases start with it. */
	penColor: string;
	attachView(view: InkCanvasView): void;
	detachView(view: InkCanvasView): void;
}

const SAVE_DELAY_MS = 800;
const EXTEND_BY = 300;

interface ActivePointer {
	action: PointerAction;
	lastX: number;
	lastY: number;
	lastClientY: number;
	scroller: HTMLElement | null;
}

type Tool = "pen" | "eraser";

/** One handwriting canvas rendered inside a Markdown code block. */
export class InkCanvasView extends MarkdownRenderChild {
	private doc: InkDoc;
	private loaded = false;
	private dirty = false;
	private saving = false;
	private saveTimer: number | null = null;
	private blockedByError = false;

	private readonly history = new History();
	private readonly router: InputRouter;
	private tool: Tool = "pen";
	private color: string = AUTO_COLOR;
	private swatchesEl!: HTMLElement;

	private readonly active = new Map<number, ActivePointer>();
	private drawing: { pointerId: number; stroke: Stroke; last: InkPoint; lastRaw: InkPoint } | null = null;
	private erased: Stroke[] = [];

	private rootEl!: HTMLElement;
	private surfaceEl!: HTMLElement;
	private canvas!: HTMLCanvasElement;
	private ctx!: CanvasRenderingContext2D;
	/** Offscreen canvas holding all finished strokes. */
	private base!: HTMLCanvasElement;
	private baseCtx!: CanvasRenderingContext2D;
	/** Filled outline of each finished stroke; strokes never change, so this is keyed by id. */
	private readonly pathCache = new Map<string, Path2D>();
	private frame: number | null = null;
	private resizeFrame: number | null = null;
	private resizeDrag: { pointerId: number; startY: number; startHeight: number; minHeight: number } | null = null;
	/** Marks the canvas's place in the note while it is shown full screen. */
	private placeholder: HTMLElement | null = null;
	private autoColor = "#222";
	private statusEl!: HTMLElement;
	private buttons: Record<string, HTMLButtonElement> = {};
	private scale = 1;
	private dpr = 1;

	constructor(
		containerEl: HTMLElement,
		private readonly host: CanvasHost,
		readonly path: string,
	) {
		super(containerEl);
		this.doc = createDoc(host.settings.defaultHeight);
		this.router = new InputRouter(host.settings.inputMode);
		this.color = host.penColor;
	}

	onload(): void {
		this.buildDom();
		this.host.attachView(this);
		void this.initialLoad();
	}

	onunload(): void {
		this.host.detachView(this);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (this.dirty) void this.save();
	}

	// ----- DOM -----

	private buildDom(): void {
		const root = this.containerEl.createDiv({ cls: "inkwell is-loading" });
		this.rootEl = root;
		const toolbar = root.createDiv({ cls: "inkwell-toolbar" });

		this.buttons.pen = this.makeButton(toolbar, "pencil", t("pen"), () => this.setTool("pen"));
		this.buttons.eraser = this.makeButton(toolbar, "eraser", t("eraser"), () => this.setTool("eraser"));
		this.swatchesEl = toolbar.createDiv({ cls: "inkwell-swatches" });
		this.renderSwatches();
		toolbar.createDiv({ cls: "inkwell-spacer" });
		this.buttons.undo = this.makeButton(toolbar, "undo-2", t("undo"), () => this.undo());
		this.buttons.redo = this.makeButton(toolbar, "redo-2", t("redo"), () => this.redo());
		this.buttons.fullscreen = this.makeButton(toolbar, "maximize-2", t("fullscreen"), () =>
			this.toggleFullscreen(),
		);

		this.surfaceEl = root.createDiv({ cls: "inkwell-surface" });
		this.canvas = this.surfaceEl.createEl("canvas", { cls: "inkwell-canvas" });
		this.base = document.createElement("canvas");
		const ctx = this.canvas.getContext("2d");
		const baseCtx = this.base.getContext("2d");
		if (!ctx || !baseCtx) throw new Error("Canvas 2D context is not available");
		this.ctx = ctx;
		this.baseCtx = baseCtx;
		this.register(() => {
			if (this.frame !== null) window.cancelAnimationFrame(this.frame);
			this.frame = null;
		});

		// Drag this bar up or down to change the canvas height.
		const handle = root.createDiv({
			cls: "inkwell-resize-handle",
			attr: { "aria-label": t("resizeHandle"), role: "separator" },
		});
		handle.createDiv({ cls: "inkwell-resize-grip" });
		this.registerDomEvent(handle, "pointerdown", (e) => this.onHandleDown(handle, e));
		this.registerDomEvent(handle, "pointermove", (e) => this.onHandleMove(e));
		this.registerDomEvent(handle, "pointerup", (e) => this.onHandleEnd(handle, e));
		this.registerDomEvent(handle, "pointercancel", (e) => this.onHandleEnd(handle, e));

		const footer = root.createDiv({ cls: "inkwell-footer" });
		this.statusEl = footer.createSpan({ cls: "inkwell-status" });
		this.makeButton(footer, "arrow-down-to-line", t("extend"), () => this.extend());

		const ownerDoc = root.ownerDocument;
		this.registerDomEvent(ownerDoc, "keydown", (e) => {
			if (e.key === "Escape" && this.placeholder) {
				e.preventDefault();
				e.stopPropagation();
				this.exitFullscreen();
			}
		});
		this.register(() => {
			// Never leave a full-screen canvas behind on the page.
			if (this.placeholder) {
				this.placeholder.remove();
				this.placeholder = null;
				this.rootEl.remove();
			}
			if (this.resizeFrame !== null) window.cancelAnimationFrame(this.resizeFrame);
		});

		// Keep the editor from treating taps on the canvas as clicks into the code block.
		for (const type of ["mousedown", "click", "dblclick"] as const) {
			this.registerDomEvent(root, type, (e) => e.stopPropagation());
		}
		for (const type of ["touchstart", "touchmove"] as const) {
			this.registerDomEvent(this.canvas, type, (e) => e.stopPropagation(), { passive: true });
		}
		this.registerDomEvent(this.canvas, "contextmenu", (e) => e.preventDefault());
		this.registerDomEvent(this.canvas, "pointerdown", (e) => this.onPointerDown(e));
		this.registerDomEvent(this.canvas, "pointermove", (e) => this.onPointerMove(e));
		this.registerDomEvent(this.canvas, "pointerup", (e) => this.onPointerEnd(e));
		this.registerDomEvent(this.canvas, "pointercancel", (e) => this.onPointerEnd(e));

		const ro = new ResizeObserver(() => this.resize());
		ro.observe(this.surfaceEl);
		this.register(() => ro.disconnect());
		this.registerEvent(this.host.app.workspace.on("css-change", () => this.redraw()));

		this.updateToolbar();
	}

	private makeButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "inkwell-button clickable-icon", attr: { "aria-label": label } });
		setIcon(b, icon);
		this.registerDomEvent(b, "click", (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	/** Builds the color swatches from the settings (called again when the palette changes). */
	private renderSwatches(): void {
		const el = this.swatchesEl;
		el.empty();
		const colors = [AUTO_COLOR, ...this.host.settings.palette];
		for (const c of colors) {
			const b = el.createEl("button", {
				cls: "inkwell-swatch",
				attr: { "aria-label": c === AUTO_COLOR ? t("themeColor") : c, "data-color": c },
			});
			const dot = b.createSpan({ cls: "inkwell-swatch-dot" });
			if (c !== AUTO_COLOR) dot.style.setProperty("--inkwell-swatch", c);
			b.addEventListener("click", () => this.setColor(c));
		}

		// Any other color, through the system color picker.
		const custom = el.createEl("button", {
			cls: "inkwell-swatch inkwell-swatch-custom",
			attr: { "aria-label": t("customColor") },
		});
		custom.createSpan({ cls: "inkwell-swatch-dot" });
		const input = el.createEl("input", { cls: "inkwell-color-input", type: "color" });
		input.tabIndex = -1;
		input.addEventListener("input", () => this.setColor(input.value.toLowerCase()));
		custom.addEventListener("click", () => {
			input.value = isHexColor(this.color) ? this.color : "#000000";
			if (typeof input.showPicker === "function") {
				try {
					input.showPicker();
					return;
				} catch {
					// Fall back to click() below.
				}
			}
			input.click();
		});
	}

	/** Re-reads the palette from settings. */
	refreshPalette(): void {
		this.renderSwatches();
		this.updateToolbar();
	}

	private setColor(c: string): void {
		this.color = c;
		this.host.penColor = c;
		this.setTool("pen");
	}

	private updateToolbar(): void {
		this.buttons.pen?.toggleClass("is-active", this.tool === "pen");
		this.buttons.eraser?.toggleClass("is-active", this.tool === "eraser");
		let matched = false;
		this.swatchesEl?.querySelectorAll<HTMLElement>(".inkwell-swatch[data-color]").forEach((b) => {
			const on = b.dataset.color === this.color;
			matched ||= on;
			b.toggleClass("is-active", on);
		});
		const custom = this.swatchesEl?.querySelector<HTMLElement>(".inkwell-swatch-custom");
		if (custom) {
			custom.toggleClass("is-active", !matched);
			const dot = custom.querySelector<HTMLElement>(".inkwell-swatch-dot");
			if (dot) {
				// Shows the picked color while one is in use; a rainbow otherwise.
				if (matched) dot.style.removeProperty("--inkwell-swatch");
				else dot.style.setProperty("--inkwell-swatch", this.color);
				dot.toggleClass("is-rainbow", matched);
			}
		}
		if (this.buttons.undo) this.buttons.undo.disabled = !this.history.canUndo();
		if (this.buttons.redo) this.buttons.redo.disabled = !this.history.canRedo();
	}

	private setStatus(text: string, isError = false): void {
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-error", isError);
	}

	private setTool(tool: Tool): void {
		this.tool = tool;
		this.updateToolbar();
	}

	// ----- Loading and saving -----

	private async initialLoad(): Promise<void> {
		try {
			const disk = await this.host.store.load(this.path);
			if (disk) this.doc = disk;
			else this.setStatus(t("statusNew", { path: this.path }));
			this.loaded = true;
			this.rootEl.removeClass("is-loading");
		} catch (e) {
			this.showLoadError(e);
		}
		this.resize();
	}

	private showLoadError(e: unknown): void {
		this.blockedByError = true;
		this.rootEl.addClass("is-error");
		const reason = e instanceof Error ? e.message : String(e);
		this.setStatus(t("loadError", { path: this.path, reason }), true);
	}

	/** Called by the plugin when the file changed on disk (sync, another pane, or our own save). */
	async onExternalChange(): Promise<void> {
		if (!this.loaded) {
			if (this.blockedByError) {
				// The file may have been repaired; try again.
				this.blockedByError = false;
				this.rootEl.removeClass("is-error");
				this.setStatus("");
				await this.initialLoad();
			}
			return;
		}
		let disk: InkDoc | null;
		try {
			disk = await this.host.store.load(this.path);
		} catch {
			return; // Possibly a partial sync; the next save reports it if it persists.
		}
		if (!disk) return;
		if (this.blockedByError) {
			// A save was refused because the file was unreadable; it is readable again.
			this.blockedByError = false;
			this.setStatus("");
		}
		const merged = mergeDocs(this.doc, disk);
		// The incoming file lacks some of our ink (e.g. a sync tool replaced it with
		// another device's copy): write the merged result back.
		if (!sameContent(merged, disk)) this.markDirty();
		if (sameContent(merged, this.doc)) return;
		const heightChanged = merged.height !== this.doc.height;
		this.doc = merged;
		if (heightChanged) this.resize();
		else this.redraw();
	}

	private markDirty(): void {
		this.dirty = true;
		this.updateToolbar();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.save();
		}, SAVE_DELAY_MS);
	}

	private async save(): Promise<void> {
		if (this.saving || !this.dirty || this.blockedByError) return;
		this.saving = true;
		this.dirty = false;
		let failed = false;
		const snapshot = this.doc;
		try {
			const merged = await this.host.store.save(this.path, snapshot);
			const next = mergeDocs(this.doc, merged);
			if (!sameContent(next, this.doc)) {
				const heightChanged = next.height !== this.doc.height;
				this.doc = next;
				if (heightChanged) this.resize();
				else this.redraw();
			}
			this.setStatus("");
		} catch (e) {
			this.dirty = true;
			failed = true;
			if (e instanceof InkFormatError) {
				this.blockedByError = true;
				try {
					const copy = await this.host.store.writeRecovery(this.path, this.doc);
					new Notice(t("recoveryNotice", { path: this.path, copy }));
					this.setStatus(t("recoveryStatus", { copy }), true);
				} catch (e2) {
					new Notice(t("recoveryFailed", { reason: (e2 as Error).message }));
				}
			} else {
				new Notice(t("saveFailedNotice", { path: this.path, reason: (e as Error).message }));
				this.setStatus(t("saveFailedStatus"), true);
			}
		} finally {
			this.saving = false;
		}
		// Edits made while this save was running still need saving.
		if (this.dirty && !failed && this.saveTimer === null) this.markDirty();
	}

	// ----- Editing -----

	private commit(next: InkDoc): void {
		this.doc = next;
		this.markDirty();
	}

	private undo(): void {
		const next = this.history.undo(this.doc);
		if (!next) return;
		this.commit(next);
		this.redraw();
	}

	private redo(): void {
		const next = this.history.redo(this.doc);
		if (!next) return;
		this.commit(next);
		this.redraw();
	}

	private extend(): void {
		if (!this.loaded || this.blockedByError) return;
		const minimum = contentBottom(this.doc.strokes);
		this.commit(withHeight(this.doc, Math.max(this.doc.height, minimum) + EXTEND_BY));
		this.resize();
	}

	// ----- Resizing by dragging the bar under the canvas -----

	private onHandleDown(handle: HTMLElement, e: PointerEvent): void {
		if (!this.loaded || this.blockedByError || this.resizeDrag) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		try {
			handle.setPointerCapture(e.pointerId);
		} catch {
			// Not fatal.
		}
		this.resizeDrag = {
			pointerId: e.pointerId,
			startY: e.clientY,
			startHeight: this.doc.height,
			// Never cut off existing ink.
			minHeight: clampHeight(contentBottom(this.doc.strokes) + 20),
		};
		this.rootEl.addClass("is-resizing");
	}

	private onHandleMove(e: PointerEvent): void {
		const drag = this.resizeDrag;
		if (!drag || drag.pointerId !== e.pointerId) return;
		e.preventDefault();
		const wanted = drag.startHeight + (e.clientY - drag.startY) / (this.scale || 1);
		const height = clampHeight(Math.max(drag.minHeight, wanted));
		if (height === this.doc.height) return;
		this.doc = { ...this.doc, height };
		if (this.resizeFrame === null) {
			this.resizeFrame = window.requestAnimationFrame(() => {
				this.resizeFrame = null;
				this.resize();
			});
		}
	}

	private onHandleEnd(handle: HTMLElement, e: PointerEvent): void {
		const drag = this.resizeDrag;
		if (!drag || drag.pointerId !== e.pointerId) return;
		this.resizeDrag = null;
		this.rootEl.removeClass("is-resizing");
		if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
		if (this.doc.height !== drag.startHeight) this.commit(withHeight(this.doc, this.doc.height));
		this.resize();
	}

	// ----- Full screen -----

	private toggleFullscreen(): void {
		if (this.placeholder) this.exitFullscreen();
		else this.enterFullscreen();
	}

	/** Moves the canvas to the top of the page, covering the whole window. */
	private enterFullscreen(): void {
		if (this.placeholder) return;
		const doc = this.rootEl.ownerDocument;
		const placeholder = doc.createElement("div");
		placeholder.className = "inkwell-placeholder";
		this.rootEl.replaceWith(placeholder);
		doc.body.appendChild(this.rootEl);
		this.placeholder = placeholder;
		this.rootEl.addClass("is-fullscreen");
		this.updateFullscreenButton();
	}

	private exitFullscreen(): void {
		if (!this.placeholder) return;
		this.rootEl.removeClass("is-fullscreen");
		this.placeholder.replaceWith(this.rootEl);
		this.placeholder = null;
		this.updateFullscreenButton();
	}

	private updateFullscreenButton(): void {
		const b = this.buttons.fullscreen;
		if (!b) return;
		const on = this.placeholder !== null;
		setIcon(b, on ? "minimize-2" : "maximize-2");
		b.setAttribute("aria-label", on ? t("exitFullscreen") : t("fullscreen"));
	}

	// ----- Pointer input -----

	private toLogical(e: PointerEvent): { x: number; y: number } {
		const rect = this.canvas.getBoundingClientRect();
		const s = rect.width > 0 ? LOGICAL_WIDTH / rect.width : 1;
		return { x: (e.clientX - rect.left) * s, y: (e.clientY - rect.top) * s };
	}

	private onPointerDown(e: PointerEvent): void {
		if (!this.loaded || this.blockedByError) return;
		this.router.mode = this.host.settings.inputMode;
		let action = this.router.onDown(
			{ pointerType: e.pointerType, button: e.button, buttons: e.buttons, timeStamp: e.timeStamp },
			this.tool,
		);
		// Only one pointer draws or erases at a time.
		if ((action === "draw" || action === "erase") && (this.drawing || this.erasing())) action = "ignore";

		const { x, y } = this.toLogical(e);
		this.active.set(e.pointerId, {
			action,
			lastX: x,
			lastY: y,
			lastClientY: e.clientY,
			scroller: action === "scroll" ? findScroller(this.canvas) : null,
		});
		e.preventDefault();
		if (action === "ignore") return;
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			// Not fatal: capture can fail for synthetic events.
		}

		if (action === "draw") {
			const p = normalizePressure(e.pointerType, e.pressure);
			const first: InkPoint = { x, y, p };
			this.drawing = {
				pointerId: e.pointerId,
				stroke: {
					id: newStrokeId(),
					color: this.color,
					width: this.host.settings.penWidth,
					points: [x, y, p],
					createdAt: Date.now(),
				},
				last: first,
				lastRaw: first,
			};
			this.schedulePresent();
		} else if (action === "erase") {
			this.erased = [];
			this.eraseAlong(x, y, x, y);
		}
	}

	private erasing(): boolean {
		for (const a of this.active.values()) if (a.action === "erase") return true;
		return false;
	}

	private onPointerMove(e: PointerEvent): void {
		const a = this.active.get(e.pointerId);
		if (!a) return;
		e.preventDefault();
		if (a.action === "scroll") {
			if (a.scroller) a.scroller.scrollTop -= e.clientY - a.lastClientY;
			a.lastClientY = e.clientY;
			return;
		}
		if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const d = this.drawing;
			const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
			for (const ev of events.length ? events : [e]) {
				const { x, y } = this.toLogical(ev);
				const raw: InkPoint = { x, y, p: normalizePressure(e.pointerType, ev.pressure) };
				d.lastRaw = raw;
				const pt = smoothInput(d.last, raw);
				if (Math.hypot(pt.x - d.last.x, pt.y - d.last.y) < 0.25) continue;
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
		this.router.onUp({ pointerType: e.pointerType, timeStamp: e.timeStamp });
		if (!a) return;
		this.active.delete(e.pointerId);
		if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

		if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const d = this.drawing;
			// Smoothing lags slightly behind the pen; finish where the pen actually lifted.
			if (Math.hypot(d.lastRaw.x - d.last.x, d.lastRaw.y - d.last.y) > 0.5) {
				d.stroke.points.push(d.lastRaw.x, d.lastRaw.y, d.last.p);
			}
			const stroke = { ...d.stroke, points: roundPoints(d.stroke.points) };
			this.drawing = null;
			const r = addStrokes(this.doc, [stroke]);
			this.history.record({ kind: "add", strokes: r.added });
			this.commit(r.doc);
			for (const s of r.added) this.addToBase(s);
		} else if (a.action === "erase") {
			if (this.erased.length) {
				this.history.record({ kind: "erase", strokes: this.erased });
				this.erased = [];
				this.markDirty();
			}
		}
	}

	private eraseAlong(x0: number, y0: number, x1: number, y1: number): void {
		const ids = strokesHitAlong(this.doc.strokes, x0, y0, x1, y1, this.host.settings.eraserRadius);
		if (ids.length === 0) return;
		const hit = new Set(ids);
		this.erased.push(...this.doc.strokes.filter((s) => hit.has(s.id)));
		this.doc = eraseStrokes(this.doc, ids);
		this.redraw();
	}

	// ----- Rendering -----
	//
	// Finished strokes are drawn once onto an offscreen "base" canvas. Each
	// frame copies the base and draws only the stroke in progress on top.

	private resize(): void {
		const cssWidth = this.surfaceEl.clientWidth;
		if (cssWidth <= 0) return;
		this.scale = cssWidth / LOGICAL_WIDTH;
		this.dpr = window.devicePixelRatio || 1;
		const cssHeight = this.doc.height * this.scale;
		this.canvas.style.height = `${cssHeight}px`;
		const w = Math.round(cssWidth * this.dpr);
		const h = Math.round(cssHeight * this.dpr);
		for (const c of [this.canvas, this.base]) {
			if (c.width !== w) c.width = w;
			if (c.height !== h) c.height = h;
		}
		this.redraw();
	}

	private readThemeColor(): string {
		const v = getComputedStyle(this.rootEl).getPropertyValue("--text-normal").trim();
		return v || "#222";
	}

	private applyTransform(ctx: CanvasRenderingContext2D): void {
		const k = this.dpr * this.scale;
		ctx.setTransform(k, 0, 0, k, 0, 0);
	}

	/** Repaints everything (after load, erase, undo, sync, resize or theme change). */
	private redraw(): void {
		if (!this.ctx) return;
		this.renderBase();
		this.present();
	}

	private renderBase(): void {
		const ctx = this.baseCtx;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.base.width, this.base.height);
		this.applyTransform(ctx);
		this.autoColor = this.readThemeColor();
		const live = new Set<string>();
		for (const s of this.doc.strokes) {
			live.add(s.id);
			this.fillStroke(ctx, s, true);
		}
		for (const id of [...this.pathCache.keys()]) if (!live.has(id)) this.pathCache.delete(id);
	}

	/** Adds one finished stroke to the base without repainting the others. */
	private addToBase(s: Stroke): void {
		this.applyTransform(this.baseCtx);
		this.fillStroke(this.baseCtx, s, true);
		this.present();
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
		if (this.drawing) {
			this.applyTransform(ctx);
			this.fillStroke(ctx, this.drawing.stroke, false);
		}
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
		let path = cache ? this.pathCache.get(s.id) : undefined;
		if (!path) {
			path = outlinePath(strokeOutline(s.points, s.width));
			if (cache) this.pathCache.set(s.id, path);
		}
		ctx.fillStyle = s.color === "auto" ? this.autoColor : s.color;
		ctx.fill(path);
	}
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

/** Nearest ancestor that scrolls vertically (the note's scroll container). */
function findScroller(el: HTMLElement): HTMLElement | null {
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
