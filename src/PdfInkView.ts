import { App, ItemView, loadPdfJs, Notice, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { addStrokes, eraseStrokes, PagedHistory } from "./history";
import { t } from "./i18n";
import { InputRouter } from "./input";
import { InkFormatError, sameInk, Stroke } from "./model";
import { clampZoom, currentPageIndex, fitScale, stepZoom } from "./pdfLayout";
import { createPdfDoc, mergePdfDocs, pageInk, pdfInkPath, PdfInkDoc, samePdfContent, withPageInk } from "./pdfModel";
import type { InkwellSettings } from "./settings";
import type { InkStore } from "./store";
import { InkLayer, InkLayerHost } from "./ui/InkLayer";
import { InkToolbar } from "./ui/InkToolbar";

export const PDF_VIEW_TYPE = "inkwell-pdf";

export interface PdfHost {
	app: App;
	settings: InkwellSettings;
	pdfStore: InkStore<PdfInkDoc>;
	saveSettings(): Promise<void>;
	attachView(view: { path: string; onExternalChange(): Promise<void> }): void;
	detachView(view: { path: string; onExternalChange(): Promise<void> }): void;
}

const SAVE_DELAY_MS = 800;
const PAGE_GAP = 16;
const SIDE_PADDING = 16;

/* Minimal shapes of the PDF.js objects we use (PDF.js ships no types through Obsidian). */
interface PdfViewport {
	width: number;
	height: number;
}
interface PdfRenderTask {
	promise: Promise<void>;
	cancel(): void;
}
interface PdfPage {
	getViewport(params: { scale: number }): PdfViewport;
	render(params: Record<string, unknown>): PdfRenderTask;
	cleanup?(): void;
}
interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPage>;
	destroy(): Promise<void>;
}

interface PageSlot {
	/** 1-based page number. */
	n: number;
	/** Size in PDF points at scale 1. */
	width: number;
	height: number;
	el: HTMLElement;
	bitmap: HTMLCanvasElement;
	layer: InkLayer | null;
	renderTask: PdfRenderTask | null;
	/** Device pixels per point the bitmap was last rendered at (0 = not rendered). */
	renderedAt: number;
	visible: boolean;
}

/**
 * Shows a PDF page by page with an ink layer on each page. Ink is stored in
 * its own JSON file (see pdfModel.ts); the PDF itself is only read.
 */
export class PdfInkView extends ItemView implements InkLayerHost {
	private file: TFile | null = null;
	/** Vault path of the ink file (used by the plugin to route file-change events). */
	path = "";
	private doc: PdfInkDoc = createPdfDoc("");
	private loaded = false;
	private dirty = false;
	private saving = false;
	private saveTimer: number | null = null;
	private blockedByError = false;

	private readonly history = new PagedHistory();
	readonly router: InputRouter;
	toolbar!: InkToolbar;

	private scrollerEl!: HTMLElement;
	private pagesEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private indicatorEl!: HTMLElement;

	private pdf: PdfDocument | null = null;
	private slots: PageSlot[] = [];
	private readonly layerPage = new Map<InkLayer, PageSlot>();
	private observer: IntersectionObserver | null = null;
	private zoom = 1;
	/** CSS pixels per PDF point at zoom 1 (fits the widest page). */
	private fit = 1;
	private renderTimer: number | null = null;
	private loadToken = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly host: PdfHost,
	) {
		super(leaf);
		this.router = new InputRouter(host.settings.inputMode);
	}

	getViewType(): string {
		return PDF_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.file ? this.file.basename : "Inkwell PDF";
	}

	getIcon(): string {
		return "pencil";
	}

	getState(): Record<string, unknown> {
		return { ...super.getState(), file: this.file?.path ?? null };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const file = (state as { file?: unknown } | null)?.file;
		if (typeof file === "string" && file !== this.file?.path) {
			const f = this.app.vault.getAbstractFileByPath(file);
			if (f instanceof TFile) await this.openFile(f);
			else this.setStatus(t("pdfLoadFailed", { path: file, reason: "not found" }), true);
		}
		await super.setState(state, result);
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
		return this.scrollerEl;
	}

	onStroke(layer: InkLayer, stroke: Stroke): void {
		const slot = this.layerPage.get(layer);
		if (!slot) return;
		const r = addStrokes(pageInk(this.doc, slot.n), [stroke]);
		this.history.record(slot.n, { kind: "add", strokes: r.added });
		this.doc = withPageInk(this.doc, slot.n, r.doc);
		this.markDirty();
		layer.acceptStroke(r.doc, r.added);
	}

	onErase(layer: InkLayer, strokes: Stroke[]): void {
		const slot = this.layerPage.get(layer);
		if (!slot) return;
		const ink = eraseStrokes(
			pageInk(this.doc, slot.n),
			strokes.map((s) => s.id),
		);
		this.doc = withPageInk(this.doc, slot.n, ink);
		layer.setInk(ink);
	}

	onEraseEnd(layer: InkLayer, erased: Stroke[]): void {
		const slot = this.layerPage.get(layer);
		if (!slot) return;
		this.history.record(slot.n, { kind: "erase", strokes: erased });
		this.markDirty();
	}

	// ----- Lifecycle -----

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("inkwell-pdf-view");

		this.toolbar = new InkToolbar(root, this.host, {
			undo: () => this.undo(),
			redo: () => this.redo(),
			clear: () => this.clearCurrentPage(),
			canClear: () => this.canEdit() && pageInk(this.doc, this.currentPage()).strokes.length > 0,
			clearLabel: t("clearPage"),
			clearConfirmLabel: t("clearPageConfirm"),
			extra: [
				{ id: "zoomOut", icon: "zoom-out", label: t("zoomOut"), onClick: () => this.setZoom(stepZoom(this.zoom, -1)) },
				{ id: "zoomIn", icon: "zoom-in", label: t("zoomIn"), onClick: () => this.setZoom(stepZoom(this.zoom, 1)) },
				{ id: "fitWidth", icon: "move-horizontal", label: t("fitWidth"), onClick: () => this.setZoom(1) },
			],
		});
		this.addChild(this.toolbar);

		this.scrollerEl = root.createDiv({ cls: "inkwell-pdf-scroller" });
		this.pagesEl = this.scrollerEl.createDiv({ cls: "inkwell-pdf-pages" });
		this.statusEl = root.createDiv({ cls: "inkwell-pdf-status" });
		this.indicatorEl = root.createDiv({ cls: "inkwell-pdf-indicator" });

		this.addAction("book-open", t("openInReader"), () => {
			if (this.file) void this.leaf.openFile(this.file);
		});

		this.registerDomEvent(root.ownerDocument, "keydown", (e) => {
			if (e.key === "Escape" && this.toolbar.handleEscape()) {
				e.preventDefault();
				e.stopPropagation();
			}
		});
		// Ctrl/Cmd + wheel zooms (and trackpad pinch, which browsers report the same way).
		this.registerDomEvent(
			this.scrollerEl,
			"wheel",
			(e) => {
				if (!e.ctrlKey && !e.metaKey) return;
				e.preventDefault();
				this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0025));
			},
			{ passive: false },
		);
		this.registerDomEvent(this.scrollerEl, "scroll", () => this.updateIndicator(), { passive: true });

		const ro = new ResizeObserver(() => this.relayout());
		ro.observe(this.scrollerEl);
		this.register(() => ro.disconnect());
		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				for (const s of this.slots) s.layer?.redraw();
			}),
		);

		if (!this.file) this.setStatus(t("pdfNoFile"));
	}

	async onClose(): Promise<void> {
		this.loadToken++;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (this.dirty) await this.save();
		this.teardownPdf();
		if (this.path) this.host.detachView(this);
	}

	/** Called by the plugin after settings change. */
	refreshPalette(): void {
		this.toolbar?.closePopover();
		this.toolbar?.refresh();
	}

	// ----- Opening a PDF -----

	private async openFile(file: TFile): Promise<void> {
		const token = ++this.loadToken;
		if (this.dirty) await this.save();
		this.teardownPdf();
		if (this.path) this.host.detachView(this);

		this.file = file;
		this.path = pdfInkPath(this.host.settings.folder, file.path);
		this.doc = createPdfDoc(file.path);
		this.loaded = false;
		this.blockedByError = false;
		this.host.attachView(this);
		// The tab title shows the PDF name.
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
		this.setStatus(t("pdfLoading"));

		try {
			const pdfjs = await loadPdfJs();
			const data = await this.app.vault.readBinary(file);
			if (token !== this.loadToken) return;
			const pdf = (await pdfjs.getDocument({ data: new Uint8Array(data) }).promise) as PdfDocument;
			if (token !== this.loadToken) {
				void pdf.destroy();
				return;
			}
			this.pdf = pdf;
			const sizes: { width: number; height: number }[] = [];
			for (let n = 1; n <= pdf.numPages; n++) {
				const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
				sizes.push({ width: vp.width, height: vp.height });
			}
			if (token !== this.loadToken) return;
			this.buildPages(sizes);
		} catch (e) {
			if (token !== this.loadToken) return;
			this.setStatus(t("pdfLoadFailed", { path: file.path, reason: (e as Error).message }), true);
			return;
		}

		try {
			const disk = await this.host.pdfStore.load(this.path);
			if (token !== this.loadToken) return;
			if (disk) this.doc = mergePdfDocs(createPdfDoc(file.path), disk);
			this.loaded = true;
			this.setStatus("");
		} catch (e) {
			this.blockedByError = true;
			this.setStatus(t("loadError", { path: this.path, reason: (e as Error).message }), true);
		}
		for (const s of this.slots) s.layer?.setInk(pageInk(this.doc, s.n));
		this.updateToolbar();
	}

	/** Called by the plugin when the open PDF was renamed or moved. */
	async handlePdfRenamed(file: TFile): Promise<void> {
		if (this.dirty) await this.save();
		this.host.detachView(this);
		this.file = file;
		this.path = pdfInkPath(this.host.settings.folder, file.path);
		this.doc = { ...this.doc, pdf: file.path };
		this.host.attachView(this);
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
	}

	private teardownPdf(): void {
		this.observer?.disconnect();
		this.observer = null;
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		this.renderTimer = null;
		for (const s of this.slots) this.releaseSlot(s);
		this.slots = [];
		this.pagesEl?.empty();
		if (this.pdf) void this.pdf.destroy();
		this.pdf = null;
	}

	private buildPages(sizes: { width: number; height: number }[]): void {
		this.pagesEl.empty();
		this.slots = sizes.map((size, i) => {
			const wrap = this.pagesEl.createDiv({ cls: "inkwell-pdf-page-wrap" });
			const el = wrap.createDiv({ cls: "inkwell-pdf-page" });
			const bitmap = el.createEl("canvas", { cls: "inkwell-pdf-bitmap" });
			wrap.createDiv({ cls: "inkwell-pdf-pagenum", text: String(i + 1) });
			return {
				n: i + 1,
				width: size.width,
				height: size.height,
				el,
				bitmap,
				layer: null,
				renderTask: null,
				renderedAt: 0,
				visible: false,
			};
		});
		this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
			root: this.scrollerEl,
			// Prepare pages one screen ahead and behind.
			rootMargin: "100% 0px 100% 0px",
		});
		for (const s of this.slots) this.observer.observe(s.el);
		this.relayout();
	}

	// ----- Layout and rendering -----

	private widestPage(): number {
		let w = 0;
		for (const s of this.slots) w = Math.max(w, s.width);
		return w;
	}

	/** CSS pixels per PDF point at the current zoom. */
	private cssScale(): number {
		return this.fit * this.zoom;
	}

	private relayout(): void {
		if (!this.scrollerEl || this.slots.length === 0) return;
		const available = this.scrollerEl.clientWidth - 2 * SIDE_PADDING;
		if (available <= 0) return;
		this.fit = fitScale(Math.min(available, 1200), this.widestPage());
		const k = this.cssScale();
		for (const s of this.slots) {
			const w = Math.round(s.width * k);
			const h = Math.round(s.height * k);
			s.el.style.width = `${w}px`;
			s.el.style.height = `${h}px`;
			if (s.layer) s.layer.layout(w);
		}
		this.pagesEl.style.gap = `${PAGE_GAP}px`;
		this.scheduleRender();
		this.updateToolbar();
		this.updateIndicator();
	}

	private setZoom(z: number): void {
		const next = clampZoom(z);
		if (Math.abs(next - this.zoom) < 1e-3) return;
		// Keep the same spot of the document under the viewport center.
		const sc = this.scrollerEl;
		const centerY = (sc.scrollTop + sc.clientHeight / 2) / Math.max(1, sc.scrollHeight);
		const centerX = (sc.scrollLeft + sc.clientWidth / 2) / Math.max(1, sc.scrollWidth);
		this.zoom = next;
		this.relayout();
		sc.scrollTop = centerY * sc.scrollHeight - sc.clientHeight / 2;
		sc.scrollLeft = centerX * sc.scrollWidth - sc.clientWidth / 2;
	}

	private onIntersect(entries: IntersectionObserverEntry[]): void {
		for (const entry of entries) {
			const slot = this.slots.find((s) => s.el === entry.target);
			if (!slot) continue;
			slot.visible = entry.isIntersecting;
			if (slot.visible) this.ensureLayer(slot);
			else this.releaseSlot(slot);
		}
		this.scheduleRender();
	}

	private ensureLayer(slot: PageSlot): void {
		if (slot.layer) return;
		// Toolbar widths assume a 1000-unit-wide page; scale them to this page.
		const layer = new InkLayer(slot.el, this, slot.width, slot.height, slot.width / 1000, "inkwell-pdf-ink");
		this.addChild(layer);
		this.layerPage.set(layer, slot);
		slot.layer = layer;
		layer.setInk(pageInk(this.doc, slot.n), false);
		layer.layout(Math.round(slot.width * this.cssScale()));
	}

	/** Frees the page's bitmaps when it is far from view (keeps memory flat on long PDFs). */
	private releaseSlot(slot: PageSlot): void {
		slot.renderTask?.cancel();
		slot.renderTask = null;
		if (slot.layer && !slot.layer.isBusy()) {
			this.layerPage.delete(slot.layer);
			this.removeChild(slot.layer);
			slot.layer = null;
		}
		slot.bitmap.width = slot.bitmap.height = 0;
		slot.renderedAt = 0;
	}

	private scheduleRender(): void {
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		// Wait for zooming to settle; until then the old bitmap is simply stretched.
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null;
			void this.renderVisible();
		}, 120);
	}

	private async renderVisible(): Promise<void> {
		const pdf = this.pdf;
		if (!pdf) return;
		const target = this.cssScale() * (window.devicePixelRatio || 1);
		for (const slot of this.slots) {
			if (!slot.visible || Math.abs(slot.renderedAt - target) < 1e-3) continue;
			slot.renderTask?.cancel();
			try {
				const page = await pdf.getPage(slot.n);
				if (pdf !== this.pdf || !slot.visible) continue;
				const viewport = page.getViewport({ scale: target });
				// Render into a fresh canvas and swap it in, so the page never flashes blank.
				const canvas = this.contentEl.ownerDocument.createElement("canvas");
				canvas.width = Math.max(1, Math.floor(viewport.width));
				canvas.height = Math.max(1, Math.floor(viewport.height));
				const ctx = canvas.getContext("2d");
				if (!ctx) continue;
				const task = page.render({ canvasContext: ctx, canvas, viewport });
				slot.renderTask = task;
				await task.promise;
				slot.renderTask = null;
				if (pdf !== this.pdf || !slot.visible) continue;
				slot.bitmap.width = canvas.width;
				slot.bitmap.height = canvas.height;
				slot.bitmap.getContext("2d")?.drawImage(canvas, 0, 0);
				canvas.width = canvas.height = 0;
				slot.renderedAt = target;
			} catch (e) {
				slot.renderTask = null;
				// A cancelled render is expected while zooming or scrolling fast.
				if ((e as { name?: string })?.name !== "RenderingCancelledException") console.warn("Inkwell PDF render", e);
			}
		}
	}

	// ----- Current page and toolbar -----

	private currentPage(): number {
		if (this.slots.length === 0) return 1;
		const sc = this.scrollerEl;
		// The scroller is the pages' offsetParent (it is positioned), so offsetTop is in scroll coordinates.
		const tops = this.slots.map((s) => s.el.offsetTop);
		const heights = this.slots.map((s) => s.el.offsetHeight);
		return this.slots[currentPageIndex(tops, heights, sc.scrollTop + sc.clientHeight / 2)].n;
	}

	private updateIndicator(): void {
		if (!this.indicatorEl) return;
		if (this.slots.length === 0) {
			this.indicatorEl.setText("");
			return;
		}
		this.indicatorEl.setText(t("pageOf", { page: this.currentPage(), total: this.slots.length }));
	}

	private updateToolbar(): void {
		if (!this.toolbar) return;
		const width = this.widestPage() || 612;
		this.toolbar.update({
			canUndo: this.history.canUndo(),
			canRedo: this.history.canRedo(),
			// CSS px per toolbar width unit on a page of this width.
			previewScale: this.cssScale() * (width / 1000),
		});
	}

	private setStatus(text: string, isError = false): void {
		if (!this.statusEl) return;
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-error", isError);
		this.statusEl.toggleClass("is-hidden", text === "");
	}

	private scrollToPage(n: number): void {
		const slot = this.slots[n - 1];
		if (slot) slot.el.scrollIntoView({ block: "center" });
	}

	// ----- Editing -----

	private applyPageInk(n: number, ink: ReturnType<typeof pageInk>): void {
		this.doc = withPageInk(this.doc, n, ink);
		const slot = this.slots[n - 1];
		if (slot?.layer) slot.layer.setInk(ink);
		else this.scrollToPage(n);
		this.markDirty();
	}

	private undo(): void {
		if (!this.canEdit()) return;
		const step = this.history.undo((n) => pageInk(this.doc, n));
		if (step) this.applyPageInk(step.page, step.ink);
	}

	private redo(): void {
		if (!this.canEdit()) return;
		const step = this.history.redo((n) => pageInk(this.doc, n));
		if (step) this.applyPageInk(step.page, step.ink);
	}

	private clearCurrentPage(): void {
		if (!this.canEdit()) return;
		const n = this.currentPage();
		const ink = pageInk(this.doc, n);
		if (ink.strokes.length === 0) return;
		const all = [...ink.strokes];
		this.history.record(n, { kind: "erase", strokes: all });
		this.applyPageInk(
			n,
			eraseStrokes(
				ink,
				all.map((s) => s.id),
			),
		);
	}

	// ----- Saving and sync -----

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
		if (this.saving || !this.dirty || this.blockedByError || !this.path) return;
		this.saving = true;
		this.dirty = false;
		let failed = false;
		const path = this.path;
		try {
			const merged = await this.host.pdfStore.save(path, this.doc);
			if (path === this.path) this.adopt(mergePdfDocs(this.doc, merged));
			this.setStatus("");
		} catch (e) {
			this.dirty = true;
			failed = true;
			if (e instanceof InkFormatError) {
				this.blockedByError = true;
				try {
					const copy = await this.host.pdfStore.writeRecovery(path, this.doc);
					new Notice(t("recoveryNotice", { path, copy }));
					this.setStatus(t("recoveryStatus", { copy }), true);
				} catch (e2) {
					new Notice(t("recoveryFailed", { reason: (e2 as Error).message }));
				}
			} else {
				new Notice(t("saveFailedNotice", { path, reason: (e as Error).message }));
				this.setStatus(t("saveFailedStatus"), true);
			}
		} finally {
			this.saving = false;
		}
		if (this.dirty && !failed && this.saveTimer === null) this.markDirty();
	}

	/** Takes over a merged document and repaints pages whose ink changed. */
	private adopt(next: PdfInkDoc): void {
		if (samePdfContent(next, this.doc)) return;
		const before = this.doc;
		this.doc = next;
		for (const s of this.slots) {
			if (!s.layer) continue;
			const b = pageInk(next, s.n);
			if (!sameInk(pageInk(before, s.n), b)) s.layer.setInk(b);
		}
	}

	/** Called by the plugin when the ink file changed on disk (sync, another pane, or our own save). */
	async onExternalChange(): Promise<void> {
		if (!this.file) return;
		let disk: PdfInkDoc | null;
		try {
			disk = await this.host.pdfStore.load(this.path);
		} catch {
			return; // Possibly a partial sync; the next save reports it if it persists.
		}
		if (!disk) return;
		if (this.blockedByError) {
			this.blockedByError = false;
			this.loaded = this.pdf !== null;
			this.setStatus("");
		}
		const merged = mergePdfDocs(this.doc, disk);
		if (!samePdfContent(merged, disk)) this.markDirty();
		this.adopt(merged);
	}
}
