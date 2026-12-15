import { App, MarkdownRenderChild, Notice, setIcon } from "obsidian";
import { contentBottom, InkPoint, normalizePressure, smoothInput, strokeOutline, strokesHitAlong } from "./geometry";
import { addStrokes, eraseStrokes, History } from "./history";
import { t } from "./i18n";
import { InputRouter, PointerAction } from "./input";
import { AUTO_COLOR, isHexColor } from "./palette";
import {
	DEFAULT_HIGHLIGHTER_COLOR,
	DrawTool,
	HIGHLIGHTER_OPACITY,
	nearestPreset,
	previewThickness,
	Tool,
	WIDTH_PRESETS,
} from "./tools";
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
	saveSettings(): Promise<void>;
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

type PopoverKind = "color" | "width";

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
	/** The pen or highlighter that was last selected; color and width apply to it. */
	private lastDrawTool: DrawTool = "pen";
	private toolbarRow!: HTMLElement;
	private popover: { kind: PopoverKind; el: HTMLElement; anchor: HTMLElement } | null = null;
	/** Set while the clear button waits for its confirming second tap. */
	private clearArmed: number | null = null;

	private readonly active = new Map<number, ActivePointer>();
	private drawing: {
		pointerId: number;
		stroke: Stroke;
		last: InkPoint;
		lastRaw: InkPoint;
		/** Highlighters ignore pen pressure. */
		constantPressure: boolean;
	} | null = null;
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
		this.buildToolbar(root);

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
			if (e.key !== "Escape") return;
			if (this.popover) {
				e.preventDefault();
				e.stopPropagation();
				this.closePopover();
			} else if (this.placeholder) {
				e.preventDefault();
				e.stopPropagation();
				this.exitFullscreen();
			}
		});
		// Tapping anywhere outside an open popover closes it.
		this.registerDomEvent(
			ownerDoc,
			"pointerdown",
			(e) => {
				const p = this.popover;
				const target = e.target as Node | null;
				if (!p || !target) return;
				if (p.el.contains(target) || p.anchor.contains(target)) return;
				this.closePopover();
			},
			{ capture: true },
		);
		this.register(() => {
			if (this.clearArmed !== null) window.clearTimeout(this.clearArmed);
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

	/**
	 * Floating toolbar:  pen · highlighter · eraser | color · width | undo · redo | clear · full screen
	 * It sticks to the top of the note while a tall canvas scrolls past.
	 */
	private buildToolbar(root: HTMLElement): void {
		this.toolbarRow = root.createDiv({ cls: "inkwell-toolbar-row" });
		const bar = this.toolbarRow.createDiv({ cls: "inkwell-toolbar", attr: { role: "toolbar" } });

		this.buttons.pen = this.makeButton(bar, "pencil", t("pen"), () => this.setTool("pen"));
		this.buttons.highlighter = this.makeButton(bar, "highlighter", t("highlighter"), () =>
			this.setTool("highlighter"),
		);
		this.buttons.eraser = this.makeButton(bar, "eraser", t("eraser"), () => this.setTool("eraser"));
		bar.createDiv({ cls: "inkwell-sep" });

		const colorBtn = this.makeButton(bar, null, t("color"), () => this.togglePopover("color", colorBtn));
		colorBtn.addClass("inkwell-color-button");
		colorBtn.createSpan({ cls: "inkwell-swatch-dot" });
		this.buttons.color = colorBtn;

		const widthBtn = this.makeButton(bar, null, t("width"), () => this.togglePopover("width", widthBtn));
		widthBtn.addClass("inkwell-width-button");
		widthBtn.createSpan({ cls: "inkwell-width-line" });
		this.buttons.width = widthBtn;
		bar.createDiv({ cls: "inkwell-sep" });

		this.buttons.undo = this.makeButton(bar, "undo-2", t("undo"), () => this.undo());
		this.buttons.redo = this.makeButton(bar, "redo-2", t("redo"), () => this.redo());
		bar.createDiv({ cls: "inkwell-sep" });

		this.buttons.clear = this.makeButton(bar, "trash-2", t("clear"), () => this.onClear());
		this.buttons.fullscreen = this.makeButton(bar, "maximize-2", t("fullscreen"), () => this.toggleFullscreen());
	}

	private makeButton(
		parent: HTMLElement,
		icon: string | null,
		label: string,
		onClick: () => void,
	): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "inkwell-button clickable-icon", attr: { "aria-label": label } });
		if (icon) setIcon(b, icon);
		this.registerDomEvent(b, "click", (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	// ----- Tool state -----

	/** The pen or highlighter whose color and width the toolbar shows. */
	private get drawTool(): DrawTool {
		return this.tool === "eraser" ? this.lastDrawTool : this.tool;
	}

	private toolColor(tool: DrawTool): string {
		return tool === "pen" ? this.host.settings.penColor : this.host.settings.highlighterColor;
	}

	private toolWidth(tool: DrawTool): number {
		return tool === "pen" ? this.host.settings.penWidth : this.host.settings.highlighterWidth;
	}

	/** Color as drawn: "auto" resolves to the theme's text color. */
	private displayColor(color: string): string {
		return color === AUTO_COLOR ? this.readThemeColor() : color;
	}

	private setTool(tool: Tool): void {
		this.tool = tool;
		if (tool !== "eraser") this.lastDrawTool = tool;
		this.closePopover();
		this.updateToolbar();
	}

	private setToolColor(color: string): void {
		const tool = this.drawTool;
		if (tool === "pen") this.host.settings.penColor = color;
		else this.host.settings.highlighterColor = color;
		this.tool = tool;
		this.updateToolbar();
		void this.host.saveSettings();
	}

	private setToolWidth(width: number): void {
		const tool = this.drawTool;
		if (tool === "pen") this.host.settings.penWidth = width;
		else this.host.settings.highlighterWidth = width;
		this.tool = tool;
		this.updateToolbar();
		void this.host.saveSettings();
	}

	/** Called by the plugin after settings change (palette, colors, widths). */
	refreshPalette(): void {
		if (this.popover?.kind === "color") this.closePopover();
		this.updateToolbar();
	}

	private updateToolbar(): void {
		if (!this.buttons.pen) return;
		for (const tool of ["pen", "highlighter", "eraser"] as const) {
			this.buttons[tool].toggleClass("is-active", this.tool === tool);
		}
		const tool = this.drawTool;
		const color = this.toolColor(tool);
		const dot = this.buttons.color.querySelector<HTMLElement>(".inkwell-swatch-dot");
		if (dot) {
			if (color === AUTO_COLOR) dot.style.removeProperty("--inkwell-swatch");
			else dot.style.setProperty("--inkwell-swatch", color);
		}
		const line = this.buttons.width.querySelector<HTMLElement>(".inkwell-width-line");
		if (line) {
			line.style.height = `${previewThickness(this.toolWidth(tool), this.scale, 8)}px`;
			if (color === AUTO_COLOR) line.style.removeProperty("--inkwell-swatch");
			else line.style.setProperty("--inkwell-swatch", color);
			line.style.opacity = tool === "highlighter" ? "0.6" : "1";
		}
		this.buttons.undo.disabled = !this.history.canUndo();
		this.buttons.redo.disabled = !this.history.canRedo();
		const armed = this.clearArmed !== null;
		this.buttons.clear.toggleClass("is-armed", armed);
		this.buttons.clear.setAttribute("aria-label", armed ? t("clearConfirm") : t("clear"));
	}

	private setStatus(text: string, isError = false): void {
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-error", isError);
	}

	// ----- Popovers (color and width) -----

	private togglePopover(kind: PopoverKind, anchor: HTMLElement): void {
		const same = this.popover?.kind === kind;
		this.closePopover();
		if (same) return;
		const el = this.toolbarRow.createDiv({ cls: `inkwell-popover inkwell-popover-${kind}` });
		if (kind === "color") this.fillColorPopover(el);
		else this.fillWidthPopover(el);
		// Center under the button, kept inside the canvas.
		const row = this.toolbarRow.getBoundingClientRect();
		const a = anchor.getBoundingClientRect();
		el.style.top = `${a.bottom - row.top + 6}px`;
		const left = a.left + a.width / 2 - row.left - el.offsetWidth / 2;
		el.style.left = `${Math.max(4, Math.min(left, row.width - el.offsetWidth - 4))}px`;
		this.popover = { kind, el, anchor };
		anchor.addClass("is-open");
	}

	private closePopover(): void {
		if (!this.popover) return;
		this.popover.anchor.removeClass("is-open");
		this.popover.el.remove();
		this.popover = null;
	}

	private fillColorPopover(el: HTMLElement): void {
		const tool = this.drawTool;
		const current = this.toolColor(tool);
		const palette = this.host.settings.palette;
		const colors =
			tool === "highlighter"
				? [DEFAULT_HIGHLIGHTER_COLOR, ...palette.filter((c) => c !== DEFAULT_HIGHLIGHTER_COLOR)]
				: [AUTO_COLOR, ...palette];
		const grid = el.createDiv({ cls: "inkwell-swatch-grid" });
		let matched = false;
		for (const c of colors) {
			const b = grid.createEl("button", {
				cls: "inkwell-swatch",
				attr: { "aria-label": c === AUTO_COLOR ? t("themeColor") : c },
			});
			const dot = b.createSpan({ cls: "inkwell-swatch-dot" });
			if (c !== AUTO_COLOR) dot.style.setProperty("--inkwell-swatch", c);
			if (c === current) {
				b.addClass("is-active");
				matched = true;
			}
			b.addEventListener("click", () => {
				this.setToolColor(c);
				this.closePopover();
			});
		}

		// Any other color, through the system color picker.
		const custom = grid.createEl("button", {
			cls: "inkwell-swatch inkwell-swatch-custom",
			attr: { "aria-label": t("customColor") },
		});
		const customDot = custom.createSpan({ cls: "inkwell-swatch-dot" });
		if (matched) customDot.addClass("is-rainbow");
		else {
			custom.addClass("is-active");
			customDot.style.setProperty("--inkwell-swatch", current);
		}
		const input = el.createEl("input", { cls: "inkwell-color-input", type: "color" });
		input.tabIndex = -1;
		input.value = isHexColor(current) ? current : "#000000";
		input.addEventListener("input", () => this.setToolColor(input.value.toLowerCase()));
		input.addEventListener("change", () => this.closePopover());
		custom.addEventListener("click", () => {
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

	private fillWidthPopover(el: HTMLElement): void {
		const tool = this.drawTool;
		const presets = WIDTH_PRESETS[tool];
		const active = nearestPreset(tool, this.toolWidth(tool));
		const color = this.displayColor(this.toolColor(tool));
		presets.forEach((w, i) => {
			const b = el.createEl("button", {
				cls: "inkwell-width-option",
				attr: { "aria-label": `${t("width")} ${i + 1}` },
			});
			if (i === active) b.addClass("is-active");
			const line = b.createSpan({ cls: "inkwell-width-line" });
			line.style.height = `${previewThickness(w, this.scale, 14)}px`;
			line.style.setProperty("--inkwell-swatch", color);
			if (tool === "highlighter") line.style.opacity = String(HIGHLIGHTER_OPACITY + 0.25);
			b.addEventListener("click", () => {
				this.setToolWidth(w);
				this.closePopover();
			});
		});
	}

	// ----- Clear -----

	/** First tap arms the button (it turns red); a second tap within 3 s clears. Undo restores. */
	private onClear(): void {
		if (!this.loaded || this.blockedByError) return;
		if (this.clearArmed === null) {
			if (this.doc.strokes.length === 0) return;
			this.clearArmed = window.setTimeout(() => {
				this.clearArmed = null;
				this.updateToolbar();
			}, 3000);
			this.updateToolbar();
			return;
		}
		window.clearTimeout(this.clearArmed);
		this.clearArmed = null;
		const all = [...this.doc.strokes];
		this.history.record({ kind: "erase", strokes: all });
		this.commit(eraseStrokes(this.doc, all.map((s) => s.id)));
		this.redraw();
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
			this.tool === "eraser" ? "eraser" : "pen",
		);
		this.closePopover();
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
			const kind = this.drawTool;
			const highlighter = kind === "highlighter";
			const p = highlighter ? 0.5 : normalizePressure(e.pointerType, e.pressure);
			const first: InkPoint = { x, y, p };
			const stroke: Stroke = {
				id: newStrokeId(),
				color: this.toolColor(kind),
				width: this.toolWidth(kind),
				points: [x, y, p],
				createdAt: Date.now(),
			};
			if (highlighter) stroke.opacity = HIGHLIGHTER_OPACITY;
			this.drawing = {
				pointerId: e.pointerId,
				stroke,
				last: first,
				lastRaw: first,
				constantPressure: highlighter,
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
				const raw: InkPoint = {
					x,
					y,
					p: d.constantPressure ? 0.5 : normalizePressure(e.pointerType, ev.pressure),
				};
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
			// Highlighter strokes are drawn underneath the ink, so they need a full repaint.
			if (stroke.opacity !== undefined) this.redraw();
			else for (const s of r.added) this.addToBase(s);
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
		this.updateToolbar(); // The width preview depends on the scale.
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
		// See-through strokes (highlighter) first, so ink stays crisp on top of them.
		for (const s of this.doc.strokes) {
			live.add(s.id);
			if (s.opacity !== undefined) this.fillStroke(ctx, s, true);
		}
		for (const s of this.doc.strokes) if (s.opacity === undefined) this.fillStroke(ctx, s, true);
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
		ctx.fillStyle = s.color === AUTO_COLOR ? this.autoColor : s.color;
		ctx.globalAlpha = s.opacity ?? 1;
		ctx.fill(path);
		ctx.globalAlpha = 1;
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
