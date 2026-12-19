import { App, MarkdownRenderChild, Menu, Notice, setIcon } from "obsidian";
import { attachmentPath, canvasPng, exportedNotice, writeBinary } from "./exportFiles";
import { canvasToPdf } from "./pdfExport";
import { contentBottom } from "./geometry";
import { addStrokes, applyOp, eraseStrokes, History, Op } from "./history";
import { t } from "./i18n";
import { InputRouter } from "./input";
import {
	clampHeight,
	createDoc,
	InkDoc,
	InkFormatError,
	LOGICAL_WIDTH,
	mergeDocs,
	PageInk,
	sameContent,
	Stroke,
	withHeight,
} from "./model";
import type { InkwellSettings } from "./settings";
import type { InkStore } from "./store";
import { DEFAULT_PAPER, Paper, PAPER_COLORS, PAPER_KINDS, PAPER_SPACINGS, paperIsDark } from "./paper";
import { findScroller, InkLayer, InkLayerHost } from "./ui/InkLayer";
import { InkToolbar } from "./ui/InkToolbar";
import { pickImage } from "./ui/imagePicker";
import { rasterizeObject } from "./ui/objectRender";

export interface CanvasHost {
	app: App;
	settings: InkwellSettings;
	store: InkStore<InkDoc>;
	saveSettings(): Promise<void>;
	attachView(view: { path: string; onExternalChange(): Promise<void> }): void;
	detachView(view: { path: string; onExternalChange(): Promise<void> }): void;
}

const SAVE_DELAY_MS = 800;
const EXTEND_BY = 300;
const MAX_ZOOM = 4;
/** Space (CSS px) between the top of the note's visible area and a pinned toolbar. */
const PIN_GAP = 6;

/** The nearest ancestor that scrolls vertically (the note's scroller), or null for the window. */
function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const oy = getComputedStyle(p).overflowY;
		if (oy === "auto" || oy === "scroll" || oy === "overlay") return p;
	}
	return null;
}

/** One handwriting canvas rendered inside a Markdown code block. */
export class InkCanvasView extends MarkdownRenderChild implements InkLayerHost {
	private doc: InkDoc;
	private loaded = false;
	private dirty = false;
	private saving = false;
	private saveTimer: number | null = null;
	private blockedByError = false;

	private readonly history = new History();
	readonly router: InputRouter;
	toolbar!: InkToolbar;
	private layer!: InkLayer;

	private rootEl!: HTMLElement;
	private surfaceEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private resizeFrame: number | null = null;
	private resizeDrag: { pointerId: number; startY: number; startHeight: number; minHeight: number } | null = null;
	/** Marks the canvas's place in the note while it is shown full screen. */
	private placeholder: HTMLElement | null = null;

	constructor(
		containerEl: HTMLElement,
		private readonly host: CanvasHost,
		readonly path: string,
		/** The note the canvas is embedded in (exports go to its attachment folder). */
		private readonly sourcePath: string,
	) {
		super(containerEl);
		this.doc = createDoc(host.settings.defaultHeight);
		this.router = new InputRouter(host.settings.inputMode);
	}

	onload(): void {
		this.buildDom();
		this.host.attachView(this);
		void this.initialLoad();
		// Keep the toolbar at the top of the note while the canvas is on screen.
		const doc = this.rootEl.ownerDocument;
		this.registerDomEvent(doc, "scroll", () => this.schedulePin(), { capture: true, passive: true });
		this.registerDomEvent(doc.defaultView ?? window, "resize", () => this.schedulePin());
		const resize = new ResizeObserver(() => this.schedulePin());
		resize.observe(this.rootEl);
		this.register(() => resize.disconnect());
		this.schedulePin();
	}

	onunload(): void {
		if (this.pinFrame !== null) (this.rootEl.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.pinFrame);
		this.pinFrame = null;
		this.host.detachView(this);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (this.dirty) void this.save();
	}

	// ----- InkLayerHost -----

	inputMode(): "pen-only" | "all" {
		return this.host.settings.inputMode;
	}

	eraserRadius(): number {
		return this.host.settings.eraserRadius;
	}

	canEdit(): boolean {
		return this.loaded && !this.blockedByError;
	}

	scroller(): HTMLElement | null {
		return findScroller(this.layer.canvas);
	}

	panBy(dx: number, dy: number): void {
		this.surfaceEl.scrollLeft -= dx;
		const sc = this.scroller();
		if (sc) sc.scrollTop -= dy;
	}

	// ----- Zoom (this device only; not saved) -----

	/** Canvas width as a multiple of the space it has (1 = fit). */
	private zoom = 1;
	private readonly touches = new Map<number, { x: number; y: number }>();
	private pinch: { dist: number; zoom: number } | null = null;
	private zoomBadge: HTMLElement | null = null;

	/** Zooms to `z`, keeping the canvas point under (clientX, clientY) in place. */
	private setZoom(z: number, clientX: number, clientY: number): void {
		const next = Math.min(MAX_ZOOM, Math.max(1, z));
		const old = this.zoom;
		if (Math.abs(next - old) < 0.001) return;
		const before = this.layer.canvas.getBoundingClientRect();
		const ax = clientX - before.left;
		const ay = clientY - before.top;
		this.zoom = next;
		this.rootEl.toggleClass("is-zoomed", next > 1);
		this.resize();
		const k = next / old;
		this.surfaceEl.scrollLeft += ax * k - ax;
		const sc = this.scroller();
		if (sc) sc.scrollTop += ay * k - ay;
		this.updateZoomBadge();
	}

	private resetZoom(): void {
		const r = this.surfaceEl.getBoundingClientRect();
		this.setZoom(1, r.left, r.top);
		this.surfaceEl.scrollLeft = 0;
	}

	private updateZoomBadge(): void {
		if (this.zoom <= 1) {
			this.zoomBadge?.remove();
			this.zoomBadge = null;
			return;
		}
		if (!this.zoomBadge) {
			const b = this.rootEl.createEl("button", { cls: "inkwell-zoom-badge", attr: { "aria-label": t("zoomReset") } });
			b.addEventListener("pointerdown", (e) => e.stopPropagation());
			b.addEventListener("click", (e) => {
				e.preventDefault();
				this.resetZoom();
			});
			this.zoomBadge = b;
		}
		this.zoomBadge.setText(`${Math.round(this.zoom * 100)}%`);
	}

	/** Two fingers pinch; Ctrl + wheel (and touchpad pinch) zooms on desktop. */
	private registerZoom(): void {
		const s = this.surfaceEl;
		const pinchState = () => {
			const [a, b] = [...this.touches.values()];
			return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
		};
		const up = (e: PointerEvent) => {
			if (!this.touches.delete(e.pointerId)) return;
			if (this.touches.size < 2) this.pinch = null;
		};
		this.registerDomEvent(
			s,
			"pointerdown",
			(e) => {
				if (e.pointerType !== "touch") return;
				this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
				if (this.touches.size === 2) this.pinch = { dist: Math.max(1, pinchState().dist), zoom: this.zoom };
				else this.pinch = null;
			},
			{ capture: true },
		);
		this.registerDomEvent(
			s,
			"pointermove",
			(e) => {
				const t0 = this.touches.get(e.pointerId);
				if (!t0) return;
				t0.x = e.clientX;
				t0.y = e.clientY;
				const p = this.pinch;
				if (!p || this.touches.size !== 2) return;
				const now = pinchState();
				this.setZoom(p.zoom * (now.dist / p.dist), now.mx, now.my);
			},
			{ capture: true },
		);
		this.registerDomEvent(s, "pointerup", up, { capture: true });
		this.registerDomEvent(s, "pointercancel", up, { capture: true });
		this.registerDomEvent(
			s,
			"wheel",
			(e) => {
				if (!e.ctrlKey) return;
				e.preventDefault();
				this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
			},
			{ passive: false },
		);
	}

	onStroke(layer: InkLayer, stroke: Stroke): void {
		const r = addStrokes(this.doc, [stroke]);
		this.history.record({ kind: "add", strokes: r.added });
		this.commit(r.doc);
		layer.acceptStroke(r.doc, r.added);
	}

	onErase(layer: InkLayer, strokes: Stroke[]): void {
		this.doc = eraseStrokes(
			this.doc,
			strokes.map((s) => s.id),
		);
		layer.setInk(this.doc);
	}

	onEraseEnd(_layer: InkLayer, erased: Stroke[]): void {
		this.history.record({ kind: "erase", strokes: erased });
		this.markDirty();
	}

	applyEdit(_layer: InkLayer, op: Op): PageInk {
		const r = applyOp(this.doc, op);
		this.history.record(r.op);
		this.commit(r.doc);
		return r.doc;
	}

	floatingContainer(): HTMLElement {
		return this.rootEl;
	}

	snapShapes(): boolean {
		return this.host.settings.shapeSnap;
	}

	tapGestures(): boolean {
		return this.host.settings.tapGestures;
	}

	// ----- DOM -----

	private buildDom(): void {
		const root = this.containerEl.createDiv({ cls: "inkwell is-loading" });
		this.rootEl = root;

		this.toolbar = new InkToolbar(root, this.host, {
			undo: () => this.undo(),
			redo: () => this.redo(),
			clear: () => this.clearAll(),
			canClear: () => this.canEdit() && this.doc.strokes.length > 0,
			insertImage: (anchor) =>
				pickImage(this.host.app, anchor, this.sourcePath, (img) =>
					this.layer.insertImage(img.src, img.width, img.height),
				),
			extra: [{ id: "fullscreen", icon: "maximize-2", label: t("fullscreen"), onClick: () => this.toggleFullscreen() }],
		});
		this.addChild(this.toolbar);

		this.surfaceEl = root.createDiv({ cls: "inkwell-surface" });
		this.layer = new InkLayer(this.surfaceEl, this, LOGICAL_WIDTH, this.doc.height);
		this.addChild(this.layer);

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
		const tools = footer.createDiv({ cls: "inkwell-footer-tools" });
		const paperBtn = tools.createEl("button", {
			cls: "inkwell-button clickable-icon",
			attr: { "aria-label": t("paper") },
		});
		setIcon(paperBtn, "notebook-text");
		this.registerDomEvent(paperBtn, "click", () => this.togglePaperPicker(paperBtn));
		const exportBtn = tools.createEl("button", {
			cls: "inkwell-button clickable-icon",
			attr: { "aria-label": t("export") },
		});
		setIcon(exportBtn, "share");
		this.registerDomEvent(exportBtn, "click", (e) => this.showExportMenu(e));
		const extend = tools.createEl("button", {
			cls: "inkwell-button clickable-icon",
			attr: { "aria-label": t("extend") },
		});
		setIcon(extend, "arrow-down-to-line");
		this.registerDomEvent(extend, "click", () => this.extend());

		this.registerDomEvent(root.ownerDocument, "keydown", (e) => {
			if (e.key !== "Escape") return;
			if (this.paperPicker) {
				this.closePaperPicker();
			} else if (this.toolbar.handleEscape() || this.placeholder) {
				if (this.placeholder) this.exitFullscreen();
			} else {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
		});
		this.registerDomEvent(
			root.ownerDocument,
			"pointerdown",
			(e) => {
				const p = this.paperPicker;
				const target = e.target as Node | null;
				if (p && target && !p.el.contains(target) && !p.anchor.contains(target)) this.closePaperPicker();
			},
			{ capture: true },
		);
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

		this.registerZoom();
		const ro = new ResizeObserver(() => this.resize());
		ro.observe(this.surfaceEl);
		this.register(() => ro.disconnect());
		this.registerEvent(this.host.app.workspace.on("css-change", () => this.layer.redraw()));
	}

	/** Called by the plugin after settings change. */
	refreshPalette(): void {
		this.toolbar.settingsChanged();
	}

	// ----- Export -----

	private showExportMenu(e: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle(t("exportPng"))
				.setIcon("image")
				.onClick(() => void this.exportPng()),
		);
		menu.addItem((item) =>
			item
				.setTitle(t("exportCanvasPdf"))
				.setIcon("file-down")
				.onClick(() => void this.exportPdf()),
		);
		menu.addItem((item) =>
			item
				.setTitle(t("copyImage"))
				.setIcon("copy")
				.onClick(() => void this.copyImage()),
		);
		menu.showAtMouseEvent(e);
	}

	/** File name base for exports: the note's name. */
	private exportBase(): string {
		const name = this.sourcePath.split("/").pop() ?? "Inkwell";
		return `${name.replace(/\.md$/i, "")} - Inkwell`;
	}

	private async exportPng(): Promise<void> {
		try {
			const blob = await canvasPng(this.layer.renderImage(2));
			const path = await attachmentPath(this.host.app, this.exportBase(), "png", this.sourcePath);
			const file = await writeBinary(this.host.app, path, new Uint8Array(await blob.arrayBuffer()));
			exportedNotice(this.host.app, file);
		} catch (err) {
			new Notice(t("exportFailed", { reason: (err as Error).message }));
		}
	}

	private async exportPdf(): Promise<void> {
		try {
			const dark = this.doc.paper ? paperIsDark(this.doc.paper) === true : false;
			const bytes = await canvasToPdf(this.doc, (s) => rasterizeObject(s, dark ? "#ececec" : "#1e1e1e", 3));
			const path = await attachmentPath(this.host.app, this.exportBase(), "pdf", this.sourcePath);
			const file = await writeBinary(this.host.app, path, bytes);
			exportedNotice(this.host.app, file);
		} catch (err) {
			new Notice(t("exportFailed", { reason: (err as Error).message }));
		}
	}

	private async copyImage(): Promise<void> {
		try {
			const blob = await canvasPng(this.layer.renderImage(2));
			await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
			new Notice(t("copied"));
		} catch (err) {
			new Notice(t("copyFailed", { reason: (err as Error).message }));
		}
	}

	// ----- Paper -----

	private paperPicker: { el: HTMLElement; anchor: HTMLElement } | null = null;

	/** Shows the doc's paper and makes "theme color" ink readable on it. */
	private applyPaper(repaint: boolean): void {
		const paper = this.doc.paper ?? null;
		this.layer.setPaper(paper, repaint);
		const dark = paper ? paperIsDark(paper) : null;
		if (dark === null) this.surfaceEl.style.removeProperty("--text-normal");
		else this.surfaceEl.style.setProperty("--text-normal", dark ? "#ececec" : "#1e1e1e");
	}

	private setPaper(patch: Partial<Paper>): void {
		if (!this.canEdit()) return;
		const current = this.doc.paper ?? DEFAULT_PAPER;
		const paper: Paper = { ...current, ...patch, changedAt: Math.max(Date.now(), current.changedAt + 1) };
		this.commit({ ...this.doc, paper });
		this.applyPaper(true);
		if (this.paperPicker) this.renderPaperPicker(this.paperPicker.el);
	}

	private togglePaperPicker(anchor: HTMLElement): void {
		if (this.paperPicker) {
			this.closePaperPicker();
			return;
		}
		const el = this.rootEl.createDiv({ cls: "inkwell-paper-picker", attr: { role: "dialog" } });
		this.paperPicker = { el, anchor };
		this.renderPaperPicker(el);
		// Above the footer, aligned to the right edge.
		const root = this.rootEl.getBoundingClientRect();
		const a = anchor.getBoundingClientRect();
		el.style.right = `${Math.max(8, root.right - a.right)}px`;
		el.style.bottom = `${root.bottom - a.top + 8}px`;
	}

	private closePaperPicker(): void {
		this.paperPicker?.el.remove();
		this.paperPicker = null;
	}

	private renderPaperPicker(el: HTMLElement): void {
		el.empty();
		const paper = this.doc.paper ?? DEFAULT_PAPER;
		const row = (label: string) => {
			el.createDiv({ cls: "inkwell-paper-label", text: label });
			return el.createDiv({ cls: "inkwell-paper-row" });
		};

		const kinds = row(t("paperKind"));
		for (const kind of PAPER_KINDS) {
			const b = kinds.createEl("button", { cls: "inkwell-paper-kind", attr: { "aria-label": t(`paper_${kind}` as const) } });
			b.toggleClass("is-active", kind === paper.kind);
			b.createDiv({ cls: `inkwell-paper-sample is-${kind}` });
			b.createSpan({ text: t(`paper_${kind}` as const) });
			b.addEventListener("click", () => this.setPaper({ kind }));
		}

		if (paper.kind !== "blank") {
			const spacing = row(t("paperSpacing"));
			PAPER_SPACINGS.forEach((s, i) => {
				const b = spacing.createEl("button", { cls: "inkwell-paper-spacing", text: ["S", "M", "L"][i] ?? String(s) });
				b.toggleClass("is-active", s === paper.spacing);
				b.addEventListener("click", () => this.setPaper({ spacing: s }));
			});
		}

		const colors = row(t("paperColor"));
		for (const c of PAPER_COLORS) {
			const b = colors.createEl("button", {
				cls: "inkwell-swatch inkwell-paper-color",
				attr: { "aria-label": c === "transparent" ? t("paperTransparent") : c },
			});
			b.toggleClass("is-active", c === paper.color);
			const dot = b.createSpan({ cls: `inkwell-swatch-dot${c === "transparent" ? " is-transparent" : ""}` });
			if (c !== "transparent") dot.style.setProperty("--inkwell-swatch", c);
			b.addEventListener("click", () => this.setPaper({ color: c }));
		}

		const actions = el.createDiv({ cls: "inkwell-paper-actions" });
		const def = actions.createEl("button", { text: t("paperMakeDefault") });
		def.addEventListener("click", () => {
			const { kind, spacing, color } = this.doc.paper ?? DEFAULT_PAPER;
			this.host.settings.defaultPaper = { kind, spacing, color, changedAt: 0 };
			void this.host.saveSettings();
			new Notice(t("paperDefaultSaved"));
		});
	}

	private updateToolbar(): void {
		this.toolbar.update({
			canUndo: this.history.canUndo(),
			canRedo: this.history.canRedo(),
			previewScale: this.layer.previewScale,
		});
	}

	private setStatus(text: string, isError = false): void {
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-error", isError);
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
		this.layer.setInk(this.doc, false);
		this.applyPaper(false);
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
		this.replaceDoc(merged);
	}

	/** Adopts a merged document, repainting or resizing as needed. */
	private replaceDoc(next: InkDoc): void {
		const heightChanged = next.height !== this.doc.height;
		this.doc = next;
		this.applyPaper(false);
		this.layer.setInk(next, !heightChanged);
		if (heightChanged) this.resize();
		if (this.paperPicker) this.renderPaperPicker(this.paperPicker.el);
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
			if (!sameContent(next, this.doc)) this.replaceDoc(next);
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

	undo(): void {
		const next = this.history.undo(this.doc);
		if (!next) return;
		this.commit(next);
		this.layer.setInk(next);
	}

	redo(): void {
		const next = this.history.redo(this.doc);
		if (!next) return;
		this.commit(next);
		this.layer.setInk(next);
	}

	private clearAll(): void {
		if (!this.canEdit() || this.doc.strokes.length === 0) return;
		const all = [...this.doc.strokes];
		this.history.record({ kind: "erase", strokes: all });
		this.commit(
			eraseStrokes(
				this.doc,
				all.map((s) => s.id),
			),
		);
		this.layer.setInk(this.doc);
	}

	private extend(): void {
		if (!this.canEdit()) return;
		const minimum = contentBottom(this.doc.strokes);
		this.commit(withHeight(this.doc, Math.max(this.doc.height, minimum) + EXTEND_BY));
		this.resize();
	}

	// ----- Size -----

	private resize(): void {
		const cssWidth = this.surfaceEl.clientWidth * this.zoom;
		if (cssWidth <= 0) return;
		this.layer.setInk(this.doc, false);
		this.layer.setLogicalSize(LOGICAL_WIDTH, this.doc.height);
		this.layer.layout(cssWidth);
		this.updateToolbar(); // The width preview depends on the scale.
	}

	// ----- Resizing by dragging the bar under the canvas -----

	private onHandleDown(handle: HTMLElement, e: PointerEvent): void {
		if (!this.canEdit() || this.resizeDrag) return;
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
		const wanted = drag.startHeight + (e.clientY - drag.startY) / (this.layer.pixelScale || 1);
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

	// ----- Toolbar pinned to the top of the note -----

	private pinFrame: number | null = null;
	/** The note's scroller, found once (and again if the canvas moved out of it). */
	private scrollerEl: HTMLElement | null = null;

	private schedulePin(): void {
		if (this.pinFrame !== null) return;
		const win = this.rootEl.ownerDocument.defaultView ?? window;
		this.pinFrame = win.requestAnimationFrame(() => {
			this.pinFrame = null;
			this.pinToolbar();
		});
	}

	/**
	 * When the top of the canvas has scrolled above the note's visible area
	 * but the canvas is still on screen, moves the toolbar down to the top of
	 * that area (never below the canvas's drawing surface).
	 */
	private pinToolbar(): void {
		const row = this.toolbar.rowEl;
		if (this.placeholder || !this.rootEl.isConnected) {
			row.style.removeProperty("transform");
			return;
		}
		if (!this.scrollerEl?.contains(this.rootEl)) this.scrollerEl = scrollParent(this.rootEl);
		const scroller = this.scrollerEl;
		const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
		const root = this.rootEl.getBoundingClientRect();
		const surfaceBottom = this.surfaceEl.offsetTop + this.surfaceEl.offsetHeight;
		const shift = Math.max(0, Math.min(viewTop + PIN_GAP - root.top, surfaceBottom - row.offsetHeight));
		if (shift > 0) row.style.transform = `translateY(${Math.round(shift)}px)`;
		else row.style.removeProperty("transform");
		row.toggleClass("is-pinned", shift > 0);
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
		this.toolbar.setButton("fullscreen", "minimize-2", t("exitFullscreen"));
		this.pinToolbar();
	}

	private exitFullscreen(): void {
		if (!this.placeholder) return;
		this.rootEl.removeClass("is-fullscreen");
		this.placeholder.replaceWith(this.rootEl);
		this.placeholder = null;
		this.toolbar.setButton("fullscreen", "maximize-2", t("fullscreen"));
		this.schedulePin();
	}
}
