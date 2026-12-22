import { App, Component, FileView, Notice, setIcon, TFile } from "obsidian";
import { addStrokes, applyOp, eraseStrokes, Op, PagedHistory, replaceStroke } from "./history";
import { t } from "./i18n";
import { InputRouter } from "./input";
import {
	estimateCardHeight,
	excerpt,
	filterMarks,
	hasNote,
	markCenterX,
	listMarks,
	markSpan,
	SIDE_CARD_MAX_WIDTH,
	SIDE_CARD_MIN_WIDTH,
	tabLanes,
} from "./marks";
import { InkFormatError, MarkStyle, newStrokeId, PageInk, sameInk, Stroke, versionOf } from "./model";
import { currentPageIndex, MARGIN_Y, writableArea } from "./pdfLayout";
import { exportedNotice, freePath, writeBinary } from "./exportFiles";
import { exportPdfWithInk } from "./pdfExport";
import { openPdfDocument, PdfDocument, readOutline, renderRegion } from "./pdfjs";
import {
	addBlankPage,
	blankKey,
	createPdfDoc,
	mergePdfDocs,
	pageInk,
	PdfInkDoc,
	removeBlankPage,
	samePdfContent,
	withPageInk,
} from "./pdfModel";
import type { InkwellSettings } from "./settings";
import type { InkStore } from "./store";
import { caretAt, roundRects, selectBetween, selectionToPageRects, TextBox, textBoxes } from "./textSelect";
import type { Tool } from "./tools";
import { InkLayer, InkLayerHost } from "./ui/InkLayer";
import { InkToolbar, markStyleLabel } from "./ui/InkToolbar";
import { fillSideCard, MarkEditor, MarkListPanel, MarkPatch } from "./ui/MarkUi";
import { makeDraggable, makeResizable } from "./ui/drag";
import { SearchPanel } from "./ui/SearchPanel";
import { ClipWindow } from "./ui/ClipWindow";
import { findInBoxes, HitContext, hitContext, hitRects, normalizeQuery } from "./textSearch";
import { flattenOutline, Section } from "./outline";
import { chooseSide, fitSize, fromSaved, isSavedPosition, Rect, rectFromPoints, selectionToRegion, toSaved } from "./floating";
import { pastedImageFile, pickImage, PickedImage, placePastedFile } from "./ui/imagePicker";
import { rasterizeObject } from "./ui/objectRender";

export interface AnnotatorHost {
	app: App;
	settings: InkwellSettings;
	pdfStore: InkStore<PdfInkDoc>;
	/** Where the ink file of the PDF at `pdfPath` belongs, per the settings. */
	inkPathFor(pdfPath: string): string;
	saveSettings(): Promise<void>;
	attachView(view: { path: string; onExternalChange(): Promise<void> }): void;
	detachView(view: { path: string; onExternalChange(): Promise<void> }): void;
	/** Writes the PDF's annotations into its annotation note and shows it. */
	exportAnnotationNote(pdf: TFile): Promise<void>;
	/** Opens a clip in a pop-out window (desktop); false where that is not possible. */
	popOutClip(pdf: string, page: number, region: Rect, width: number, height: number): Promise<boolean>;
	/** Per-device remembered values (panel positions); null when none. */
	loadLocal(key: string): unknown;
	saveLocal(key: string, value: unknown): void;
}

/** Keys of remembered panel positions (per device). */
const EDITOR_POS_KEY = "mark-editor-position";
const PANEL_POS_KEY = "mark-list-place";
const SEARCH_POS_KEY = "search-panel-place";
/** The see-through setting last chosen for clip windows (new ones start with it). */
const CLIP_OPACITY_KEY = "clip-opacity";
/** Search matches kept at most (a very common word in a long book would find thousands). */
const MAX_HITS = 2000;
/** Size (CSS px) of the page preview beside the search panel, and how many drawn pages to keep. */
const PREVIEW_WIDTH = 420;
const PREVIEW_HEIGHT = 340;
const PREVIEW_CACHE = 6;
/** Room (CSS px) kept free above the reader's bottom edge for Inkwell's toolbar. */
const TOOLBAR_ROOM = 72;
/** The mark editor goes beside the page when a margin is at least this wide (CSS px). */
const EDITOR_MIN_WIDTH = 260;

/**
 * Selectors for Obsidian's PDF reader (PDF.js viewer). Obsidian has no public
 * API for its reader, so these are the only places that depend on its DOM.
 */
const PAGE_SELECTOR = "div.page[data-page-number]";
const PAPER_SELECTOR = ".canvasWrapper";
const VIEWER_SCROLLER_SELECTOR = ".pdf-viewer-container";

const SAVE_DELAY_MS = 800;
/** A side card is only shown where the margin beside the page has at least this much room. */
/** Width (CSS px) of the note tabs stuck to the page side. */
const TAB_WIDTH = 7;

interface PageEntry {
	/** "3" for PDF page 3, "b:<id>" for a blank page. */
	key: string;
	/** The PDF page number (for a blank page: the page it follows, whose size it takes). */
	n: number;
	/** Set for blank pages. */
	blankId: string | null;
	pageEl: HTMLElement;
	/** The page's paper box (PDF.js canvas wrapper) the layer is sized to. */
	paper: HTMLElement | null;
	/** Our element holding the ink canvas (inside the paper box, or around it with margins). */
	host: HTMLElement | null;
	/** Background sheet shown in the writable margins. */
	sheet: HTMLElement | null;
	/** Whether the current layer covers the margins. */
	marginMode: boolean;
	layer: InkLayer | null;
	/** Tabs at the page's side for marks whose notes cannot be shown in a side card. */
	tabs: HTMLElement | null;
	/** Highlights of search matches on this page (inside the paper box). */
	found: HTMLElement | null;
	visible: boolean;
	text: TextBox[] | null;
	textLoading: Promise<void> | null;
}

/**
 * Adds Inkwell to one tab of Obsidian's own PDF reader: an ink layer on each
 * visible page, a floating toolbar, and text annotations. The reader keeps
 * doing everything else (rendering, scrolling, zoom, text selection, links).
 * Ink lives in its own JSON file; the PDF is only read.
 */
export class PdfAnnotator extends Component implements InkLayerHost {
	/** Vault path of the ink file (the plugin routes file-change events by it). */
	path: string;
	readonly router: InputRouter;
	toolbar!: InkToolbar;

	private doc: PdfInkDoc;
	private loaded = false;
	private dirty = false;
	private saving = false;
	private saveTimer: number | null = null;
	private blockedByError = false;
	/** Keyed by page key: "3" for PDF page 3, "b:<id>" for a blank page. */
	private readonly history = new PagedHistory<string>();

	private pdf: PdfDocument | null = null;
	private readonly sizes = new Map<number, { width: number; height: number }>();
	private readonly entries = new Map<HTMLElement, PageEntry>();
	private readonly layerEntry = new Map<InkLayer, PageEntry>();
	private intersection: IntersectionObserver | null = null;
	private resize: ResizeObserver | null = null;
	private scanFrame: number | null = null;

	/** Our floating UI (toolbar, popovers, editor, side card, list) over the reader. */
	private uiEl!: HTMLElement;
	private hidden = false;
	/** Writable margins around the pages (remembered per PDF). */
	private margins: boolean;

	constructor(
		private readonly view: FileView,
		private readonly host: AnnotatorHost,
		public file: TFile,
	) {
		super();
		this.path = host.inkPathFor(file.path);
		this.doc = createPdfDoc(file.path);
		this.router = new InputRouter(host.settings.inputMode);
		this.margins = host.settings.marginPdfs.includes(file.path);
	}

	private get root(): HTMLElement {
		return this.view.contentEl;
	}

	private get win(): Window {
		return this.root.ownerDocument.defaultView ?? window;
	}

	onload(): void {
		const root = this.root;
		root.addClass("inkwell-pdf-host");
		this.uiEl = root.createDiv({ cls: "inkwell-native-ui" });

		this.toolbar = new InkToolbar(this.uiEl, this.host, {
			undo: () => this.undo(),
			redo: () => this.redo(),
			clear: () => this.clearCurrentPage(),
			canClear: () => this.canEdit() && pageInk(this.doc, this.currentPage()).strokes.length > 0,
			clearLabel: t("clearPage"),
			clearConfirmLabel: t("clearPageConfirm"),
			textTool: true,
			readTool: true,
			insertImage: (anchor) => pickImage(this.host.app, anchor, this.file.path, (img) => this.placeImage(img)),
			extra: [
				{ id: "blank", icon: "file-plus-2", label: t("insertBlankPage"), onClick: () => this.insertBlankPage() },
				{ id: "margins", icon: "frame", label: t("pdfMargins"), onClick: () => this.toggleMargins() },
				{ id: "clip", icon: "crop", label: t("clipTool"), onClick: () => this.toggleClipMode(), newGroup: true },
				{ id: "search", icon: "search", label: t("searchPdf"), onClick: () => this.toggleSearch() },
				{ id: "marks", icon: "list", label: t("markList"), onClick: () => this.toggleMarkList() },
				{ id: "export", icon: "file-down", label: t("exportPdf"), onClick: () => void this.exportPdf() },
			],
		});
		this.addChild(this.toolbar);
		this.toolbar.setButtonActive("margins", this.margins);
		root.toggleClass("inkwell-margins", this.margins);
		this.register(this.toolbar.onToolChange((tool) => this.onToolChange(tool)));
		this.onToolChange(this.toolbar.tool);

		this.host.attachView(this);
		this.register(() => this.host.detachView(this));

		// The reader resizes a page's paper box when zooming: follow it.
		this.resize = new ResizeObserver((items) => {
			this.sizeBlankPages();
			for (const item of items) {
				for (const e of this.entries.values()) if (e.paper === item.target) this.positionHost(e);
				// The reader itself got wider or narrower: room for side cards changed.
				if (item.target === this.observedScroller) for (const e of this.entries.values()) this.updateNoteTabs(e);
			}
			this.repositionFloating();
		});
		const mutation = new MutationObserver(() => this.scheduleScan());
		mutation.observe(root, { childList: true, subtree: true });
		this.register(() => {
			mutation.disconnect();
			this.resize?.disconnect();
			this.intersection?.disconnect();
			if (this.scanFrame !== null) this.win.cancelAnimationFrame(this.scanFrame);
		});

		// Scroll events do not bubble; capture them from the reader's scroller, whenever it appears.
		this.registerDomEvent(root, "scroll", () => this.repositionFloating(), { capture: true, passive: true });

		this.registerInteraction();
		void this.loadDocument();
	}

	onunload(): void {
		this.closeEditor();
		this.panel?.destroy();
		this.panel = null;
		this.closeSearch();
		this.exitClipMode();
		for (const w of this.clips) w.destroy();
		this.clips = [];
		this.clipLayer?.remove();
		this.clipLayer = null;
		this.hideSelectionPopover();
		this.hideSideCard();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (this.dirty) void this.save();
		for (const e of this.entries.values()) this.releaseLayer(e);
		this.entries.clear();
		this.uiEl.remove();
		this.root.removeClass("inkwell-margins");
		this.root.style.removeProperty("--inkwell-page-gap");
		this.root.removeClass("inkwell-pdf-host");
		this.root.removeClass("inkwell-drawing");
		if (this.pdf) void this.pdf.destroy();
		this.pdf = null;
	}

	/** Puts an image on the page being read, selected and ready to move. */
	private placeImage(img: PickedImage): void {
		const n = this.currentPage();
		const e = [...this.entries.values()].find((p) => p.n === n && !p.blankId);
		e?.layer?.insertImage(img.src, img.width, img.height);
	}

	/** Shows or hides Inkwell's toolbar and ink on this PDF. */
	setHidden(hidden: boolean): void {
		this.hidden = hidden;
		this.root.toggleClass("inkwell-hidden", hidden);
		if (hidden) {
			this.toolbar.selectTool("read");
			this.closeSearch();
			this.exitClipMode();
			this.closeEditor();
			this.hideSelectionPopover();
			this.hideSideCard();
		}
		for (const e of this.entries.values()) this.updateNoteTabs(e);
	}

	isHidden(): boolean {
		return this.hidden;
	}

	/** Called by the plugin after settings change. */
	refreshPalette(): void {
		this.toolbar.settingsChanged();
		this.editor?.refreshPalette();
	}

	// ----- Loading -----

	private async loadDocument(): Promise<void> {
		try {
			this.pdf = await openPdfDocument(this.host.app, this.file);
		} catch (e) {
			new Notice(t("pdfLoadFailed", { path: this.file.path, reason: (e as Error).message }));
			return;
		}
		try {
			const disk = await this.host.pdfStore.load(this.path);
			if (disk) this.doc = mergePdfDocs(createPdfDoc(this.file.path), disk);
			this.loaded = true;
			// Pages that came on screen while the file was being read got an empty layer.
			for (const e of this.entries.values()) e.layer?.setInk(pageInk(this.doc, e.key));
		} catch (e) {
			this.blockedByError = true;
			new Notice(t("loadError", { path: this.path, reason: (e as Error).message }));
		}
		this.scan();
		this.updateToolbar();
	}

	private async pageSize(n: number): Promise<{ width: number; height: number } | null> {
		const known = this.sizes.get(n);
		if (known) return known;
		const pdf = this.pdf;
		if (!pdf || n < 1 || n > pdf.numPages) return null;
		const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
		const size = { width: vp.width, height: vp.height };
		this.sizes.set(n, size);
		return size;
	}

	/** Loads the text runs of a page once (used by the stylus text tool). */
	private loadText(e: PageEntry): Promise<void> {
		if (e.blankId) e.text = []; // a blank page has no text
		if (e.text) return Promise.resolve();
		if (e.textLoading) return e.textLoading;
		const pdf = this.pdf;
		if (!pdf) return Promise.resolve();
		e.textLoading = (async () => {
			try {
				const page = await pdf.getPage(e.n);
				const content = await page.getTextContent();
				e.text = textBoxes(content.items, page.getViewport({ scale: 1 }).transform);
			} catch (err) {
				console.warn("Inkwell: could not read text of page", e.n, err);
				e.text = [];
			} finally {
				e.textLoading = null;
			}
		})();
		return e.textLoading;
	}

	// ----- Pages of the reader -----

	/** The reader's scrolling element (also what a finger drag scrolls while drawing). */
	scroller(): HTMLElement | null {
		return this.root.querySelector<HTMLElement>(VIEWER_SCROLLER_SELECTOR) ?? this.root;
	}

	private scheduleScan(): void {
		if (this.scanFrame !== null) return;
		this.scanFrame = this.win.requestAnimationFrame(() => {
			this.scanFrame = null;
			this.scan();
		});
	}

	private observedScroller: HTMLElement | null = null;

	/** Finds the reader's page elements and keeps our layers attached to them. */
	private scan(): void {
		if (!this.pdf) return;
		const scroller = this.scroller();
		if (scroller && scroller !== this.observedScroller) {
			if (this.observedScroller) this.resize?.unobserve(this.observedScroller);
			this.observedScroller = scroller;
			this.resize?.observe(scroller);
		}
		if (!this.intersection) {
			this.intersection = new IntersectionObserver((items) => this.onIntersect(items), {
				root: scroller,
				rootMargin: "50% 0px 50% 0px",
			});
		}
		const seen = new Set<HTMLElement>();
		for (const pageEl of Array.from(this.root.querySelectorAll<HTMLElement>(PAGE_SELECTOR))) {
			seen.add(pageEl);
			let e = this.entries.get(pageEl);
			if (!e) {
				const n = Number(pageEl.getAttribute("data-page-number"));
				if (!Number.isInteger(n) || n < 1) continue;
				e = {
					key: String(n),
					n,
					blankId: null,
					pageEl,
					paper: null,
					host: null,
					sheet: null,
					marginMode: false,
					layer: null,
					tabs: null,
					found: null,
					visible: false,
					text: null,
					textLoading: null,
				};
				this.entries.set(pageEl, e);
				this.intersection.observe(pageEl);
			}
			// PDF.js may rebuild a page's content (e.g. after zooming): re-attach our layer.
			if (e.visible) void this.ensureLayer(e);
		}
		for (const [el, e] of [...this.entries]) {
			if (!seen.has(el) && !e.blankId) {
				this.releaseLayer(e);
				this.intersection.unobserve(el);
				this.entries.delete(el);
			}
		}
		this.syncBlankPages();
	}

	// ----- Export -----

	private exporting = false;

	/**
	 * Writes "<name> (Inkwell).pdf" next to the PDF: a copy with the ink and
	 * marks drawn in (vector), blank pages inserted, and pages grown to show
	 * margin ink when margins are on. The original PDF is not touched.
	 */
	private async exportPdf(): Promise<void> {
		const pdf = this.pdf;
		if (!pdf || this.exporting) return;
		this.exporting = true;
		this.toolbar.setButtonDisabled("export", true);
		const progress = new Notice(t("exporting"), 0);
		try {
			const bytes = new Uint8Array(await this.host.app.vault.readBinary(this.file));
			const out = await exportPdfWithInk(
				bytes,
				this.doc,
				async (n) => {
					const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
					return {
						width: vp.width,
						height: vp.height,
						toPdf: (x, y) => {
							const p = vp.convertToPdfPoint(x, y);
							return [p[0], p[1]];
						},
					};
				},
				{ margins: this.margins, rasterize: (s) => rasterizeObject(s, "#1e1e1e", 4) },
			);
			const folder = this.file.parent?.path ?? "";
			const path = freePath(this.host.app, folder === "/" ? "" : folder, `${this.file.basename} (Inkwell)`, "pdf");
			const file = await writeBinary(this.host.app, path, out);
			progress.hide();
			exportedNotice(this.host.app, file);
		} catch (e) {
			progress.hide();
			new Notice(t("exportFailed", { reason: (e as Error).message }));
		} finally {
			this.exporting = false;
			this.toolbar.setButtonDisabled("export", false);
		}
	}

	// ----- Blank pages -----

	/** Places an element for each blank page right after the PDF page it follows. */
	private syncBlankPages(): void {
		if (!this.intersection) return;
		const pageByN = new Map<number, HTMLElement>();
		for (const e of this.entries.values()) if (!e.blankId) pageByN.set(e.n, e.pageEl);
		const wanted = new Set(this.doc.blanks.map((b) => b.id));
		for (const [el, e] of [...this.entries]) {
			if (e.blankId && (!wanted.has(e.blankId) || !pageByN.has(e.n))) {
				this.releaseLayer(e, true);
				this.intersection.unobserve(el);
				el.remove();
				this.entries.delete(el);
			}
		}
		let anchor: HTMLElement | null = null;
		let anchorPage = -1;
		for (const b of this.doc.blanks) {
			const pageEl = pageByN.get(b.after);
			if (!pageEl) continue;
			if (b.after !== anchorPage) {
				anchor = pageEl;
				anchorPage = b.after;
			}
			let entry = [...this.entries.values()].find((e) => e.blankId === b.id) ?? null;
			if (!entry) {
				const el = this.createBlankElement(b.id);
				entry = {
					key: blankKey(b.id),
					n: b.after,
					blankId: b.id,
					pageEl: el,
					paper: null,
					host: null,
					sheet: null,
					marginMode: false,
					layer: null,
					tabs: null,
					found: null,
					visible: false,
					text: null,
					textLoading: null,
				};
				this.entries.set(el, entry);
				this.intersection.observe(el);
			}
			// PDF.js may rebuild its pages; keep the blank page right after its anchor.
			if (anchor && anchor.nextElementSibling !== entry.pageEl) anchor.after(entry.pageEl);
			anchor = entry.pageEl;
		}
		this.sizeBlankPages();
	}

	private createBlankElement(id: string): HTMLElement {
		const el = this.root.ownerDocument.createElement("div");
		el.className = "inkwell-blank-page";
		el.dataset.inkwellBlank = id;
		el.createDiv({ cls: "inkwell-blank-label", text: t("blankPage") });
		const del = el.createEl("button", {
			cls: "inkwell-blank-delete clickable-icon",
			attr: { "aria-label": t("removeBlankPage") },
		});
		setIcon(del, "x");
		let armed: number | null = null;
		del.addEventListener("click", (ev) => {
			ev.stopPropagation();
			if (armed === null) {
				// First tap arms; a second tap within 3 s removes the page.
				del.addClass("is-armed");
				del.setAttribute("aria-label", t("removeBlankPageConfirm"));
				armed = window.setTimeout(() => {
					armed = null;
					del.removeClass("is-armed");
					del.setAttribute("aria-label", t("removeBlankPage"));
				}, 3000);
				return;
			}
			window.clearTimeout(armed);
			armed = null;
			this.removeBlank(id);
		});
		return el;
	}

	/** Blank pages take the size of the PDF page they follow (it changes with zoom). */
	private sizeBlankPages(): void {
		for (const e of this.entries.values()) {
			if (!e.blankId) continue;
			const page = this.entryFor(e.n);
			const ref = page?.pageEl.querySelector<HTMLElement>(PAPER_SELECTOR) ?? page?.pageEl;
			if (!ref) continue;
			const w = `${ref.clientWidth}px`;
			const h = `${ref.clientHeight}px`;
			if (e.pageEl.style.width !== w) e.pageEl.style.width = w;
			if (e.pageEl.style.height !== h) e.pageEl.style.height = h;
		}
	}

	private insertBlankPage(): void {
		if (!this.canEdit()) return;
		const after = this.currentPage();
		const id = newStrokeId().replace(/[^A-Za-z0-9_-]/g, "");
		this.doc = addBlankPage(this.doc, { id, after, createdAt: Date.now() });
		this.markDirty();
		this.scan();
		const el = [...this.entries.values()].find((e) => e.blankId === id)?.pageEl;
		el?.scrollIntoView({ block: "center" });
	}

	private removeBlank(id: string): void {
		if (!this.canEdit()) return;
		this.doc = removeBlankPage(this.doc, id);
		this.markDirty();
		this.scan();
	}

	private onIntersect(items: IntersectionObserverEntry[]): void {
		for (const item of items) {
			const e = this.entries.get(item.target as HTMLElement);
			if (!e) continue;
			e.visible = item.isIntersecting;
			if (e.visible) void this.ensureLayer(e);
			else this.releaseLayer(e);
		}
	}

	private async ensureLayer(e: PageEntry): Promise<void> {
		// A blank page is its own paper; a PDF page's paper is PDF.js's canvas wrapper.
		const paper = e.blankId ? e.pageEl : e.pageEl.querySelector<HTMLElement>(PAPER_SELECTOR);
		if (!paper) return; // not rendered yet; the next DOM change brings us back
		const margins = this.margins && !e.blankId;
		// Normally inside the paper box, so PDF.js's live zoom transforms move the ink too
		// and it shares a compositing group with the PDF canvas (for multiply). With
		// writable margins it sits on the page element (which does not clip) around the paper.
		const parent = margins ? e.pageEl : paper;
		if (e.host && e.host.parentElement === parent && e.layer && e.marginMode === margins && e.paper === paper) {
			this.positionHost(e);
			// The reader may have rebuilt the paper box's children.
			if (e.found && e.found.parentElement !== paper) this.paintFound(e);
			return;
		}
		const size = await this.pageSize(e.n);
		if (!size || !e.visible) return;
		if (e.layer && e.marginMode !== margins) this.releaseLayer(e, true);

		if (this.win.getComputedStyle(paper).position === "static") paper.style.position = "relative";
		if (e.paper !== paper) {
			if (e.paper) this.resize?.unobserve(e.paper);
			e.paper = paper;
			this.resize?.observe(paper);
		}
		if (!e.host) {
			e.host = paper.ownerDocument.createElement("div");
			e.host.className = "inkwell-native-host";
		}
		e.host.toggleClass("is-margins", margins);
		if (e.host.parentElement !== parent) parent.appendChild(e.host);
		if (margins && !e.sheet) {
			// The light "paper" shown in the margins, behind the PDF page.
			e.sheet = paper.ownerDocument.createElement("div");
			e.sheet.className = "inkwell-margin-sheet";
			e.pageEl.prepend(e.sheet);
		}
		if (!e.layer) {
			const area = writableArea(size.width, size.height, margins);
			const layer = new InkLayer(e.host, this, area.w, area.h, size.width / 1000, "inkwell-pdf-ink");
			layer.setFluid(true);
			layer.setOrigin(area.ox, area.oy);
			this.addChild(layer);
			this.layerEntry.set(layer, e);
			e.layer = layer;
			e.marginMode = margins;
			layer.setInk(pageInk(this.doc, e.key), false);
		}
		this.positionHost(e);
		this.paintFound(e);
		if (this.toolbar.tool === "text") void this.loadText(e);
		this.updateToolbar();
	}

	/** Sizes the layer (and the margin sheet) to the page's paper box. */
	private positionHost(e: PageEntry): void {
		const paper = e.paper;
		const host = e.host;
		if (!paper || !host || !e.layer) return;
		if (e.marginMode) {
			const pw = paper.clientWidth;
			const ph = paper.clientHeight;
			const area = writableArea(pw, ph, true);
			// Room between pages for the top and bottom margins: one value for every page
			// (pages off screen included), so nothing jumps while scrolling.
			this.root.style.setProperty("--inkwell-page-gap", `${Math.round(MARGIN_Y * ph)}px`);
			for (const el of [host, e.sheet]) {
				if (!el) continue;
				el.style.left = `${paper.offsetLeft + area.ox}px`;
				el.style.top = `${paper.offsetTop + area.oy}px`;
				el.style.width = `${area.w}px`;
				el.style.height = `${area.h}px`;
			}
			e.layer.layout(area.w);
		} else {
			e.layer.layout(host.clientWidth || paper.clientWidth);
		}
		this.updateNoteTabs(e);
	}

	/** A page was repainted (its marks may have changed): refresh its note tabs. */
	layerRedrawn(layer: InkLayer): void {
		const e = this.layerEntry.get(layer);
		if (e) this.updateNoteTabs(e);
	}

	/** Removes a page's layer (kept while a pen is on it, unless `force`). */
	private releaseLayer(e: PageEntry, force = false): void {
		if (e.layer && (force || !e.layer.isBusy())) {
			this.layerEntry.delete(e.layer);
			this.removeChild(e.layer);
			e.layer = null;
		}
		if (e.layer) return;
		e.host?.remove();
		e.host = null;
		e.tabs?.remove();
		e.tabs = null;
		e.found?.remove();
		e.found = null;
		e.sheet?.remove();
		e.sheet = null;
		if (e.paper) this.resize?.unobserve(e.paper);
		e.paper = null;
	}

	/** Turns writable margins around this PDF's pages on or off. */
	private toggleMargins(): void {
		this.margins = !this.margins;
		const list = new Set(this.host.settings.marginPdfs);
		if (this.margins) list.add(this.file.path);
		else list.delete(this.file.path);
		this.host.settings.marginPdfs = [...list];
		void this.host.saveSettings();
		this.root.toggleClass("inkwell-margins", this.margins);
		if (!this.margins) this.root.style.removeProperty("--inkwell-page-gap");
		this.toolbar.setButtonActive("margins", this.margins);
		this.closeEditor();
		for (const e of this.entries.values()) this.releaseLayer(e, true);
		this.scan();
	}

	/** The entry of PDF page `n` (not a blank page). */
	private entryFor(n: number): PageEntry | null {
		return this.entryForKey(String(n));
	}

	private entryForKey(key: string): PageEntry | null {
		for (const e of this.entries.values()) if (e.key === key) return e;
		return null;
	}

	/** The page in the middle of the reader's viewport. */
	private currentPage(): number {
		const list = [...this.entries.values()].filter((e) => !e.blankId).sort((a, b) => a.n - b.n);
		if (list.length === 0) return 1;
		const sc = this.scroller();
		if (!sc) return list[0].n;
		const box = sc.getBoundingClientRect();
		const tops = list.map((e) => e.pageEl.getBoundingClientRect().top - box.top);
		const heights = list.map((e) => e.pageEl.getBoundingClientRect().height);
		return list[currentPageIndex(tops, heights, box.height / 2)].n;
	}

	// ----- InkLayerHost -----

	inputMode(): "pen-only" | "all" {
		return this.host.settings.inputMode;
	}

	eraserRadius(): number {
		return this.host.settings.eraserRadius;
	}

	canEdit(): boolean {
		return this.loaded && !this.blockedByError && !this.hidden;
	}

	onStroke(layer: InkLayer, stroke: Stroke): void {
		const e = this.layerEntry.get(layer);
		if (!e) return;
		const r = addStrokes(pageInk(this.doc, e.key), [stroke]);
		this.history.record(e.key, { kind: "add", strokes: r.added });
		this.doc = withPageInk(this.doc, e.key, r.doc);
		this.markDirty();
		layer.acceptStroke(r.doc, r.added);
		if (stroke.rects) this.refreshPanel();
	}

	onErase(layer: InkLayer, strokes: Stroke[]): void {
		const e = this.layerEntry.get(layer);
		if (!e) return;
		const ink = eraseStrokes(
			pageInk(this.doc, e.key),
			strokes.map((s) => s.id),
		);
		this.doc = withPageInk(this.doc, e.key, ink);
		layer.setInk(ink);
	}

	onEraseEnd(layer: InkLayer, erased: Stroke[]): void {
		const e = this.layerEntry.get(layer);
		if (!e) return;
		this.history.record(e.key, { kind: "erase", strokes: erased });
		this.markDirty();
		if (erased.some((s) => s.rects)) this.refreshPanel();
	}

	applyEdit(layer: InkLayer, op: Op): PageInk {
		const e = this.layerEntry.get(layer);
		if (!e) return layer.getInk();
		const r = applyOp(pageInk(this.doc, e.key), op);
		this.history.record(e.key, r.op);
		this.doc = withPageInk(this.doc, e.key, r.doc);
		this.markDirty();
		this.refreshPanel();
		return r.doc;
	}

	floatingContainer(): HTMLElement {
		return this.uiEl;
	}

	snapShapes(): boolean {
		return this.host.settings.shapeSnap;
	}

	tapGestures(): boolean {
		return this.host.settings.tapGestures;
	}

	// ----- Tools -----

	private onToolChange(tool: Tool): void {
		this.closeEditor();
		this.hideSelectionPopover();
		// While a drawing tool is active our canvases take the input instead of the reader's text layer.
		this.root.toggleClass("inkwell-drawing", tool !== "read");
		this.root.toggleClass("is-text-tool", tool === "text" || tool === "type");
		if (tool === "text") for (const e of this.entries.values()) if (e.layer) void this.loadText(e);
	}

	// ----- Stylus text tool (drag across text) -----

	private selection: { entry: PageEntry; anchor: ReturnType<typeof caretAt> } | null = null;

	onTextSelect(
		layer: InkLayer,
		phase: "start" | "move" | "end",
		x: number,
		y: number,
		info: { clientX: number; clientY: number; moved: boolean },
	): void {
		const e = this.layerEntry.get(layer);
		if (!e) return;
		const boxes = e.text;
		const style = this.toolbar.markStyle();
		if (phase === "start") {
			this.closeEditor();
			if (!boxes) void this.loadText(e);
			this.selection = { entry: e, anchor: boxes ? caretAt(boxes, x, y) : null };
			return;
		}
		const sel = this.selection;
		if (!sel || sel.entry !== e) return;
		if (!sel.anchor && boxes) sel.anchor = caretAt(boxes, x, y);
		if (phase === "move") {
			if (!boxes || !sel.anchor) return;
			const focus = caretAt(boxes, x, y);
			if (focus) layer.setPreview(selectBetween(boxes, sel.anchor, focus).rects, style.color, style.style);
			return;
		}
		this.selection = null;
		layer.setPreview(null);
		if (!info.moved) {
			const hit = layer.highlightAt(x, y);
			if (hit) this.openEditor(e.n, hit.id, false);
			else if (boxes && boxes.length === 0) new Notice(t("noTextOnPage"));
			return;
		}
		if (!boxes || !sel.anchor) {
			if (boxes && boxes.length === 0) new Notice(t("noTextOnPage"));
			return;
		}
		const focus = caretAt(boxes, x, y);
		if (!focus) return;
		const { rects, text } = selectBetween(boxes, sel.anchor, focus);
		const id = this.addMark(e.n, rects, text, style.color, style.style);
		if (id) this.openEditor(e.n, id, true);
	}

	/** Creates a text mark on a page; returns its id. */
	private addMark(page: number, rects: number[], text: string, color: string, style: MarkStyle): string | null {
		if (!this.canEdit() || rects.length === 0) return null;
		const mark: Stroke = {
			id: newStrokeId(),
			color,
			width: 0,
			points: [],
			createdAt: Date.now(),
			rects: roundRects(rects),
			text,
		};
		if (style !== "highlight") mark.style = style;
		const r = addStrokes(pageInk(this.doc, page), [mark]);
		this.history.record(String(page), { kind: "add", strokes: r.added });
		this.doc = withPageInk(this.doc, page, r.doc);
		this.markDirty();
		const layer = this.entryFor(page)?.layer;
		if (layer) layer.acceptStroke(r.doc, r.added);
		this.refreshPanel();
		return r.added[0]?.id ?? null;
	}

	// ----- Reading mode: native text selection, hover and click -----

	private selectionPopover: HTMLElement | null = null;
	private selectionTimer: number | null = null;

	private registerInteraction(): void {
		const root = this.root;
		const doc = root.ownerDocument;

		// Text selected with the reader's own selection: offer to mark it.
		this.registerDomEvent(root, "pointerup", () => this.queueSelectionCheck(30));
		this.registerDomEvent(doc, "selectionchange", () => this.queueSelectionCheck(350));

		// Hover a mark (or its note pin): show its side card (mouse only).
		this.registerDomEvent(root, "pointermove", (e) => {
			if (e.pointerType !== "mouse" || e.buttons !== 0 || this.editor || this.hidden) return;
			// Moving onto the card keeps it, so it can be clicked.
			if (this.sideCard?.contains(e.target as Node)) return;
			this.hoverMark(this.markAtPoint(e.clientX, e.clientY));
		});
		this.registerDomEvent(root, "pointerleave", () => {
			if (!this.editor) this.hoverMark(null);
		});

		// Click a mark in reading mode: open its editor (unless text is being selected).
		this.registerDomEvent(root, "click", (e) => {
			if (this.toolbar.tool !== "read" || this.hidden) return;
			if (this.uiEl.contains(e.target as Node)) return;
			const sel = this.win.getSelection();
			if (sel && !sel.isCollapsed) return;
			const hit = this.markAtPoint(e.clientX, e.clientY);
			if (hit) this.openEditor(hit.page, hit.mark.id, false);
		});

		// Tapping outside the editor closes it (the whole edit becomes one undo step).
		this.registerDomEvent(
			root,
			"pointerdown",
			(e) => {
				const target = e.target as Node | null;
				if (!target) return;
				if (this.selectionPopover && !this.selectionPopover.contains(target)) this.hideSelectionPopover();
				if (!this.editor) return;
				if (this.editor.el.contains(target) || this.sideCard?.contains(target)) return;
				// A click on the same mark reopens it right away; anything else just closes.
				this.closeEditor();
			},
			{ capture: true },
		);

		// Ctrl/Cmd + V puts a copied image on the page (the reader itself has no use for a paste).
		this.registerDomEvent(doc, "paste", (e) => {
			if (e.defaultPrevented || this.hidden || !this.canEdit()) return;
			if (this.host.app.workspace.getActiveViewOfType(FileView) !== this.view) return;
			const target = elementOf(e.target as Node | null);
			if (target?.closest("input, textarea, [contenteditable='true'], .modal-container")) return;
			const file = pastedImageFile(e.clipboardData);
			if (!file) return;
			e.preventDefault();
			void placePastedFile(this.host.app, file, this.file.path, (img) => this.placeImage(img));
		});

		this.registerDomEvent(doc, "keydown", (e) => {
			if (e.key !== "Escape" || !root.isShown()) return;
			if (this.toolbar.handleEscape()) {
				// closed a toolbar popover
			} else if (this.selectionPopover) {
				this.hideSelectionPopover();
			} else if (this.editor) {
				this.closeEditor();
			} else if (this.panel) {
				this.toggleMarkList();
			} else {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
		});
	}

	/** The topmost mark under a window point, on whichever page is there. */
	private markAtPoint(clientX: number, clientY: number): { page: number; mark: Stroke } | null {
		for (const e of this.entries.values()) {
			if (!e.layer) continue;
			const r = e.layer.canvas.getBoundingClientRect();
			if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) continue;
			const p = e.layer.clientToLogical(clientX, clientY);
			const mark = e.layer.highlightAt(p.x, p.y);
			return mark ? { page: e.n, mark } : null;
		}
		return null;
	}

	private queueSelectionCheck(delay: number): void {
		if (this.selectionTimer !== null) window.clearTimeout(this.selectionTimer);
		this.selectionTimer = window.setTimeout(() => {
			this.selectionTimer = null;
			this.checkSelection();
		}, delay);
	}

	/** Shows the quick menu next to text selected with the reader's own selection. */
	private checkSelection(): void {
		if (this.toolbar.tool !== "read" || this.hidden || !this.canEdit()) return;
		const sel = this.win.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
			this.hideSelectionPopover();
			return;
		}
		const range = sel.getRangeAt(0);
		const startPage = elementOf(range.startContainer)?.closest<HTMLElement>(PAGE_SELECTOR);
		const endPage = elementOf(range.endContainer)?.closest<HTMLElement>(PAGE_SELECTOR);
		if (!startPage || startPage !== endPage || !this.root.contains(startPage)) {
			this.hideSelectionPopover();
			return;
		}
		const e = this.entries.get(startPage);
		const size = e ? this.sizes.get(e.n) : null;
		const paper = startPage.querySelector<HTMLElement>(PAPER_SELECTOR);
		if (!e || !size || !paper) return;
		const rects = selectionToPageRects(
			Array.from(range.getClientRects()),
			paper.getBoundingClientRect(),
			size.width,
			size.height,
		);
		const text = sel.toString().trim();
		if (rects.length === 0 || !text) return;
		this.showSelectionPopover(range.getBoundingClientRect(), e.n, rects, text);
	}

	private showSelectionPopover(anchor: DOMRect, page: number, rects: number[], text: string): void {
		this.hideSelectionPopover();
		const pop = this.uiEl.createDiv({ cls: "inkwell-selection-popover", attr: { role: "toolbar" } });
		const style = this.toolbar.markStyle();
		const create = (color: string, openNote: boolean) => {
			const id = this.addMark(page, rects, text, color, style.style);
			this.win.getSelection()?.removeAllRanges();
			this.hideSelectionPopover();
			if (id) {
				this.toolbar.rememberMarkColor(color);
				if (openNote) this.openEditor(page, id, false);
			}
		};
		for (const c of this.host.settings.markPalette) {
			const b = pop.createEl("button", { cls: "inkwell-swatch", attr: { "aria-label": `${markStyleLabel(style.style)} ${c}` } });
			b.createSpan({ cls: "inkwell-swatch-dot" }).style.setProperty("--inkwell-swatch", c);
			b.toggleClass("is-active", c === style.color);
			b.addEventListener("click", () => create(c, false));
		}
		pop.createDiv({ cls: "inkwell-sep" });
		this.popButton(pop, "highlighter", markStyleLabel(style.style), () => create(style.color, false));
		this.popButton(pop, "message-square-plus", t("markAddNote"), () => create(style.color, true));
		this.popButton(pop, "copy", t("copyText"), () => {
			void this.copy(text);
			this.hideSelectionPopover();
		});
		// Keep the native selection while pressing our buttons.
		pop.addEventListener("pointerdown", (ev) => ev.preventDefault());
		this.selectionPopover = pop;
		const ui = this.uiEl.getBoundingClientRect();
		const w = pop.offsetWidth;
		const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - w / 2 - ui.left, ui.width - w - 8));
		const below = anchor.bottom - ui.top + 8;
		const top = below + pop.offsetHeight < ui.height - 70 ? below : anchor.top - ui.top - pop.offsetHeight - 8;
		pop.style.left = `${left}px`;
		pop.style.top = `${Math.max(8, top)}px`;
	}

	private popButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): void {
		const b = parent.createEl("button", { cls: "inkwell-pop-button", attr: { "aria-label": label } });
		setIcon(b.createSpan({ cls: "inkwell-mark-action-icon" }), icon);
		b.createSpan({ text: label });
		b.addEventListener("click", onClick);
	}

	private hideSelectionPopover(): void {
		this.selectionPopover?.remove();
		this.selectionPopover = null;
	}

	// ----- Mark editor, side card and list -----

	private editor: MarkEditor | null = null;
	/** The mark's version when the editor opened; one undo step covers the whole edit. */
	private editBefore: Stroke | null = null;
	private hovered: { page: number; id: string } | null = null;
	private sideCard: HTMLElement | null = null;
	private connector: HTMLElement | null = null;
	private panel: MarkListPanel | null = null;

	private findMark(page: number, id: string): Stroke | null {
		return pageInk(this.doc, page).strokes.find((s) => s.id === id) ?? null;
	}

	private openEditor(page: number, id: string, compact: boolean): void {
		this.closeEditor();
		this.hideSelectionPopover();
		const mark = this.findMark(page, id);
		if (!mark) return;
		this.editBefore = mark;
		this.editor = new MarkEditor(
			this.uiEl,
			mark,
			page,
			{
				change: (patch) => this.changeMark(page, id, patch),
				copyText: () => void this.copy(this.findMark(page, id)?.text ?? ""),
				copyQuote: () => void this.copy(this.quoteWithLink(this.findMark(page, id)?.text ?? "", page)),
				remove: () => this.deleteMark(page, id),
				palette: () => this.host.settings.markPalette,
				setPalette: (colors) => {
					this.host.settings.markPalette = colors;
					void this.host.saveSettings(); // refreshes this editor and the toolbar
				},
			},
			compact,
		);
		const el = this.editor.el;
		// Re-place it when it grows (the compact form unfolds, notes wrap).
		this.resize?.observe(el);
		// Drag the editor by its header; it opens there again next time. Double-click the header to undo that.
		const isHead = (t: Element) => t.closest(".inkwell-mark-head") !== null;
		makeDraggable(el, {
			handle: isHead,
			margin: { top: 8, right: 8, bottom: TOOLBAR_ROOM, left: 8 },
			end: (left, top) => {
				const room = this.floatRoom();
				this.host.saveLocal(EDITOR_POS_KEY, toSaved(left, top, el.offsetWidth, el.offsetHeight, room.w, room.h));
				this.repositionFloating();
			},
		});
		el.addEventListener("dblclick", (e) => {
			if (!isHead(e.target as Element)) return;
			this.host.saveLocal(EDITOR_POS_KEY, null);
			this.repositionFloating();
		});
		this.entryFor(page)?.layer?.setEmphasis(id);
		this.repositionFloating();
		this.refreshPanel();
	}

	private closeEditor(): void {
		const ed = this.editor;
		if (!ed) return;
		this.resize?.unobserve(ed.el);
		ed.destroy();
		this.editor = null;
		const page = ed.pageNumber;
		const after = this.findMark(page, ed.markId);
		const before = this.editBefore;
		this.editBefore = null;
		if (before && after && versionOf(after) !== versionOf(before)) {
			this.history.record(String(page), { kind: "update", before: [before], after: [after] });
			this.updateToolbar();
		}
		this.entryFor(page)?.layer?.setEmphasis(null);
		this.hideSideCard();
		this.refreshPanel();
	}

	private changeMark(page: number, id: string, patch: MarkPatch): void {
		const mark = this.findMark(page, id);
		if (!mark || !this.canEdit()) return;
		const next: Stroke = { ...mark, ...patch };
		if (!next.note) delete next.note;
		if (!next.sideNote) delete next.sideNote;
		if (next.style === "highlight") delete next.style;
		delete next.opacity;
		const r = replaceStroke(pageInk(this.doc, page), next);
		if (!r.stored) return;
		this.doc = withPageInk(this.doc, page, r.doc);
		this.entryFor(page)?.layer?.setInk(r.doc);
		this.markDirty();
		if (patch.color) this.toolbar.rememberMarkColor(patch.color);
		if (patch.style) this.toolbar.rememberMarkStyle(patch.style);
		this.editor?.update(r.stored);
		this.repositionFloating();
		this.refreshPanel();
	}

	private deleteMark(page: number, id: string): void {
		const mark = this.findMark(page, id);
		this.editBefore = null;
		this.closeEditor();
		if (!mark) return;
		this.history.record(String(page), { kind: "erase", strokes: [mark] });
		this.applyPageInk(String(page), eraseStrokes(pageInk(this.doc, page), [id]));
	}

	private hoverMark(hit: { page: number; mark: Stroke } | null): void {
		// Every mark shows its card beside the page on hover (where there is room).
		const key = hit ? { page: hit.page, id: hit.mark.id } : null;
		this.root.toggleClass("inkwell-over-mark", hit !== null && this.toolbar.tool === "read");
		if (key?.id === this.hovered?.id) return;
		this.hovered = key;
		this.repositionFloating();
	}

	/** A mark's first rectangle in window coordinates, if its page has a layer. */
	private markClientBox(page: number, id: string): DOMRect | null {
		const layer = this.entryFor(page)?.layer;
		const box = layer?.markBox(id);
		if (!layer || !box) return null;
		const r = layer.canvas.getBoundingClientRect();
		// markBox is in untransformed CSS pixels; the reader may scale the page live while zooming.
		const sx = r.width / Math.max(1, layer.canvas.clientWidth);
		return new DOMRect(r.left + box.x * sx, r.top + box.y * sx, box.w * sx, box.h * sx);
	}

	/** Room for floating panels: the reader minus the strip kept for the toolbar at its bottom. */
	private floatRoom(): { w: number; h: number } {
		return { w: this.uiEl.clientWidth, h: this.uiEl.clientHeight - TOOLBAR_ROOM + 8 };
	}

	/**
	 * Re-places the editor, the side card and the list (after scroll, zoom,
	 * resize or edits). The editor goes where the user last dragged it; until
	 * then, into the margin beside the page next to its mark, so it does not
	 * cover the text. While it is open, the side card is not shown (the editor
	 * shows the same and more).
	 */
	private repositionFloating(): void {
		const ui = this.uiEl.getBoundingClientRect();
		this.placePanel();
		const ed = this.editor;
		if (!ed) {
			if (this.hovered) this.showSideCard(this.hovered.page, this.hovered.id, ui);
			else this.hideSideCard();
			return;
		}
		this.hideSideCard();
		const el = ed.el;
		// Natural width first; a margin placement below may narrow it.
		el.style.removeProperty("width");
		el.style.removeProperty("min-width");
		let w = el.offsetWidth;
		let h = el.offsetHeight;
		const room = this.floatRoom();
		const box = this.markClientBox(ed.pageNumber, ed.markId);
		const mark = this.findMark(ed.pageNumber, ed.markId);
		const saved = this.host.loadLocal(EDITOR_POS_KEY);
		const e = this.entryFor(ed.pageNumber);
		const sc = this.scroller();
		let left: number;
		let top: number;
		if (isSavedPosition(saved)) {
			({ left, top } = fromSaved(saved, w, h, room.w, room.h));
		} else if (box && e && sc) {
			const { paper, roomLeft, roomRight } = this.sideRoom(e, sc);
			const side = chooseSide(box.left + box.width / 2, paper.left, paper.right, roomLeft, roomRight, EDITOR_MIN_WIDTH);
			if (side) {
				// Narrower than usual when the margin is: it still beats covering the text.
				const fit = Math.min(w, side === "right" ? roomRight : roomLeft);
				if (fit < w) {
					el.style.width = `${fit}px`;
					el.style.minWidth = "0";
					w = el.offsetWidth;
					h = el.offsetHeight;
				}
				left = side === "right" ? paper.right + 12 - ui.left : paper.left - 12 - w - ui.left;
				top = box.top - ui.top - 4;
			} else {
				// No margin wide enough: below the marked lines (or above them), so the marked text stays visible.
				left = box.left - ui.left;
				const below = box.bottom - ui.top + 8;
				top = below + h < room.h ? below : box.top - ui.top - h - 8;
			}
			left = Math.max(8, Math.min(left, room.w - w - 8));
			top = Math.max(8, Math.min(top, room.h - h));
		} else {
			left = Math.max(8, room.w / 2 - w / 2);
			top = 60;
		}
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
		// A line to the mark when the editor sits beside the page.
		const paperBox = e?.paper?.getBoundingClientRect();
		const besidePage = paperBox && (left + ui.left >= paperBox.right || left + w + ui.left <= paperBox.left);
		if (box && mark && besidePage) {
			const onRight = left + ui.left >= (paperBox?.right ?? 0);
			// The middle of the editor's header row.
			this.drawConnector(onRight ? left : left + w, top + 25, box, onRight, mark.color, ui);
		} else this.hideConnector();
	}

	private placePanel(): void {
		if (this.panel) this.placeFloatingPanel(this.panel.el, PANEL_POS_KEY);
		if (this.searchPanel) this.placeFloatingPanel(this.searchPanel.el, SEARCH_POS_KEY);
	}

	/** Shows a panel (list or search) where the user last dragged it, or in its default corner. */
	private placeFloatingPanel(el: HTMLElement, key: string): void {
		const saved = this.host.loadLocal(key);
		if (!isSavedPosition(saved)) {
			for (const p of ["left", "top", "right", "bottom", "width", "height"]) el.style.removeProperty(p);
			return;
		}
		const room = this.floatRoom();
		const w = Math.max(240, Math.min(saved.w ?? el.offsetWidth, room.w - 16));
		const h = Math.max(200, Math.min(saved.h ?? el.offsetHeight, room.h - 16));
		const { left, top } = fromSaved(saved, w, h, room.w, room.h);
		el.style.width = `${w}px`;
		el.style.height = `${h}px`;
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
		el.style.right = "auto";
		el.style.bottom = "auto";
	}

	/** A thin line in the mark's color from (x, y) (reader coordinates) to the mark. */
	private drawConnector(x: number, y: number, box: DOMRect, toRight: boolean, color: string, ui: DOMRect): void {
		this.connector ??= this.uiEl.createDiv({ cls: "inkwell-side-connector" });
		const line = this.connector;
		line.style.setProperty("--inkwell-swatch", color === "auto" ? "var(--text-normal)" : color);
		const endX = (toRight ? box.right : box.left) - ui.left;
		const endY = box.top + box.height / 2 - ui.top;
		const dx = endX - x;
		const dy = endY - y;
		line.style.left = `${x}px`;
		line.style.top = `${y}px`;
		line.style.width = `${Math.hypot(dx, dy)}px`;
		line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
	}

	private hideConnector(): void {
		this.connector?.remove();
		this.connector = null;
	}

	/**
	 * Shows the side card in the margin beside the page, linked to the mark: on
	 * the side nearer the mark when it has room, else the other side. It is never
	 * placed over the page: with no room in either margin it is not shown.
	 */
	private showSideCard(page: number, id: string, ui: DOMRect): void {
		const mark = this.findMark(page, id);
		const e = this.entryFor(page);
		const box = this.markClientBox(page, id);
		const sc = this.scroller();
		if (!mark || !e || !box || !sc) {
			this.hideSideCard();
			return;
		}
		const { paper, roomLeft, roomRight } = this.sideRoom(e, sc);
		const side = chooseSide(box.left + box.width / 2, paper.left, paper.right, roomLeft, roomRight, SIDE_CARD_MIN_WIDTH);
		// The card takes whatever room the margin has; a note too long for it shows as a tab instead.
		const width = Math.min(SIDE_CARD_MAX_WIDTH, side === "right" ? roomRight : roomLeft);
		if (!side || this.cardTooTall(mark, width, sc)) {
			this.hideSideCard();
			return;
		}
		if (!this.sideCard) {
			this.sideCard = this.uiEl.createDiv({ cls: "inkwell-side-card" });
			this.sideCard.addEventListener("click", () => {
				const target = this.hovered;
				if (target && !this.editor) this.openEditor(target.page, target.id, false);
			});
		}
		const card = this.sideCard;
		fillSideCard(card, page, mark, false);
		card.style.width = `${width}px`;
		const left = side === "right" ? paper.right + 12 - ui.left : paper.left - 12 - width - ui.left;
		const top = Math.max(8, Math.min(box.top - ui.top - 4, ui.height - card.offsetHeight - 70));
		card.style.left = `${left}px`;
		card.style.top = `${top}px`;
		// From the middle of the card's header row (padding 11 + half of 18).
		this.drawConnector(side === "right" ? left : left + width, top + 20, box, side === "right", mark.color, ui);
	}

	/** Space (CSS px) between the page and the edges of the reader, for side cards. */
	private sideRoom(e: PageEntry, sc: HTMLElement): { paper: DOMRect; roomLeft: number; roomRight: number } {
		const paper = (e.pageEl.querySelector<HTMLElement>(PAPER_SELECTOR) ?? e.pageEl).getBoundingClientRect();
		const view = sc.getBoundingClientRect();
		return { paper, roomRight: view.right - paper.right - 24, roomLeft: paper.left - view.left - 24 };
	}

	/** Whether a mark's card at `width` would be too long to show beside the page. */
	private cardTooTall(mark: Stroke, width: number, sc: HTMLElement): boolean {
		return estimateCardHeight(mark, width) > Math.min(420, sc.clientHeight * 0.6);
	}

	/**
	 * Marks whose card cannot be shown beside the page get a small tab in their
	 * color, stuck to the page's side next to the mark: every mark when the
	 * margin is too narrow for cards, and marks whose notes are too long for a
	 * card otherwise. Clicking a tab opens the mark's editor.
	 */
	private updateNoteTabs(e: PageEntry): void {
		const sc = this.scroller();
		const paper = e.paper;
		const size = this.sizes.get(e.n);
		const marks =
			e.layer && paper && size && !this.hidden ? pageInk(this.doc, e.key).strokes.filter((s) => s.rects) : [];
		if (!marks.length || !sc || !paper || !size) {
			e.tabs?.remove();
			e.tabs = null;
			return;
		}
		const { roomLeft, roomRight } = this.sideRoom(e, sc);
		// Each mark's card goes in the margin nearer to it (see showSideCard); no room there means a tab.
		const tabbed = marks.filter((m) => {
			const side = chooseSide(markCenterX(m) ?? 0, 0, size.width, roomLeft, roomRight, SIDE_CARD_MIN_WIDTH);
			if (!side) return true;
			const width = Math.min(SIDE_CARD_MAX_WIDTH, side === "right" ? roomRight : roomLeft);
			return hasNote(m) && this.cardTooTall(m, width, sc);
		});
		if (!tabbed.length) {
			e.tabs?.remove();
			e.tabs = null;
			return;
		}
		if (!e.tabs) e.tabs = e.pageEl.ownerDocument.createElement("div");
		e.tabs.className = "inkwell-note-tabs";
		// The reader may rebuild a page's children; put the tabs back if so.
		if (e.tabs.parentElement !== e.pageEl) e.pageEl.appendChild(e.tabs);
		const tabs = e.tabs;
		tabs.empty();
		// Stick out on the side with more room; inside the page edge when there is none at all.
		const onRight = roomRight >= roomLeft;
		const outside = Math.max(roomLeft, roomRight) + 24 >= TAB_WIDTH + 2;
		tabs.toggleClass("is-left", !onRight);
		tabs.toggleClass("is-inside", !outside);
		const k = paper.clientWidth / size.width;
		const x = onRight
			? paper.offsetLeft + paper.clientWidth - (outside ? 0 : TAB_WIDTH)
			: paper.offsetLeft - (outside ? TAB_WIDTH : 0);
		// Pixel spans next to each mark; marks on the same lines get tabs side by side.
		const placed = tabbed.flatMap((m) => {
			const span = markSpan(m);
			if (!span) return [];
			const h = Math.max(14, (span.bottom - span.top) * k);
			const top = paper.offsetTop + ((span.top + span.bottom) / 2) * k - h / 2;
			return [{ m, top, bottom: top + h }];
		});
		const lanes = tabLanes(placed);
		// Further tabs step away from the page outside it, and into it when inside.
		const step = (TAB_WIDTH + 3) * (onRight === outside ? 1 : -1);
		placed.forEach(({ m, top, bottom }, i) => {
			const label = m.note || m.sideNote || m.text || "";
			const tab = tabs.createDiv({ cls: "inkwell-note-tab", attr: { "aria-label": excerpt(label, 80) } });
			tab.style.setProperty("--inkwell-swatch", m.color === "auto" ? "var(--text-normal)" : m.color);
			tab.style.left = `${x + lanes[i] * step}px`;
			tab.style.top = `${top}px`;
			tab.style.height = `${bottom - top}px`;
			tab.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				this.openEditor(e.n, m.id, false);
			});
			tab.addEventListener("pointerenter", () => {
				if (!this.editor) e.layer?.setEmphasis(m.id);
			});
			tab.addEventListener("pointerleave", () => {
				if (!this.editor) e.layer?.setEmphasis(null);
			});
		});
	}

	private hideSideCard(): void {
		this.sideCard?.remove();
		this.connector?.remove();
		this.sideCard = null;
		this.connector = null;
	}

	private toggleMarkList(): void {
		if (!this.panel) this.closeSearch();
		if (this.panel) {
			this.panel.destroy();
			this.panel = null;
			this.toolbar.setButtonActive("marks", false);
			return;
		}
		this.panel = new MarkListPanel(
			this.uiEl,
			{
				open: (entry) => this.revealMark(entry.page, entry.mark.id),
				close: () => this.toggleMarkList(),
				exportNote: () => void this.host.exportAnnotationNote(this.file),
			},
			(entries, query) => filterMarks(entries, query, markStyleLabel),
		);
		this.makePanelDraggable(this.panel.el, PANEL_POS_KEY);
		this.placePanel();
		this.toolbar.setButtonActive("marks", true);
		this.refreshPanel();
	}

	/**
	 * Drag a panel by its header and resize it by its corner grip; it opens
	 * there, at that size, next time. Double-click the header to undo both.
	 */
	private makePanelDraggable(el: HTMLElement, key: string): void {
		const isHead = (t: Element) => t.closest(".inkwell-mark-panel-header") !== null;
		const remember = () => {
			const room = this.floatRoom();
			this.host.saveLocal(key, {
				...toSaved(el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight, room.w, room.h),
				w: el.offsetWidth,
				h: el.offsetHeight,
			});
			this.placePanel();
		};
		makeDraggable(el, {
			handle: isHead,
			keepSize: true,
			margin: { top: 8, right: 8, bottom: TOOLBAR_ROOM, left: 8 },
			end: remember,
		});
		const grip = el.createDiv({ cls: "inkwell-panel-grip", attr: { "aria-label": t("resizePanel") } });
		makeResizable(el, grip, {
			minWidth: 240,
			minHeight: 200,
			margin: { right: 8, bottom: TOOLBAR_ROOM },
			end: remember,
		});
		el.addEventListener("dblclick", (e) => {
			if (!isHead(e.target as Element)) return;
			this.host.saveLocal(key, null);
			this.placePanel();
		});
	}

	// ----- Searching the PDF's text -----

	private searchPanel: SearchPanel | null = null;
	/** Bumped for every new search; a running search stops when it changes. */
	private searchGen = 0;
	/** The last query, offered again when the panel reopens. */
	private searchQuery = "";
	/** Text runs of pages read for searching (page number to runs). */
	private readonly pageTexts = new Map<number, TextBox[]>();
	private hits: { page: number; y: number; rects: number[]; context: HitContext }[] = [];
	private currentHit = -1;

	/** Opens the search panel, or puts the cursor in its field when it is already open. */
	openSearch(): void {
		if (this.hidden) return;
		if (this.searchPanel) this.searchPanel.focus();
		else this.toggleSearch();
	}

	/** Opens or closes the search panel (the toolbar button). */
	private toggleSearch(): void {
		if (this.searchPanel) {
			this.closeSearch();
			return;
		}
		if (this.panel) this.toggleMarkList();
		const panel = new SearchPanel(
			this.uiEl,
			{
				search: (q) => void this.runSearch(q),
				open: (i) => {
					this.hidePreview();
					void this.openHit(i);
				},
				preview: (i, row) => this.schedulePreview(i, row),
				previewEnd: () => this.scheduleHidePreview(),
				close: () => this.closeSearch(),
			},
			this.searchQuery,
		);
		this.searchPanel = panel;
		// Group results under the PDF's chapters once its outline is read.
		void this.outlineSections().then((sections) => {
			if (this.searchPanel === panel && sections.length) panel.setSections(sections);
		});
		this.makePanelDraggable(panel.el, SEARCH_POS_KEY);
		this.placePanel();
		this.toolbar.setButtonActive("search", true);
		panel.focus();
		if (this.searchQuery) void this.runSearch(this.searchQuery);
	}

	private closeSearch(): void {
		this.searchGen++;
		this.hidePreview();
		this.searchPanel?.destroy();
		this.searchPanel = null;
		this.hits = [];
		this.currentHit = -1;
		for (const e of this.entries.values()) this.paintFound(e);
		this.toolbar?.setButtonActive("search", false);
	}

	/** Searches every page for `query`, showing results as pages are read. */
	private async runSearch(query: string): Promise<void> {
		const gen = ++this.searchGen;
		this.searchQuery = query;
		this.hidePreview();
		this.hits = [];
		this.currentHit = -1;
		const panel = this.searchPanel;
		const pdf = this.pdf;
		for (const e of this.entries.values()) this.paintFound(e);
		if (!panel) return;
		if (!normalizeQuery(query) || !pdf) {
			panel.setResults(query, [], null);
			return;
		}
		const total = pdf.numPages;
		let shownAt = 0;
		for (let n = 1; n <= total && this.hits.length < MAX_HITS; n++) {
			const boxes = await this.pageText(n);
			if (gen !== this.searchGen) return; // a newer search took over
			for (const hit of findInBoxes(boxes, query)) {
				const rects = hitRects(boxes, hit);
				this.hits.push({ page: n, y: rects[1] ?? 0, rects, context: hitContext(boxes, hit) });
				if (this.hits.length >= MAX_HITS) break;
			}
			// Update the list now and then, so long PDFs show results while reading.
			if (n === total || n - shownAt >= 8) {
				shownAt = n;
				panel.setResults(query, this.hits, n < total ? { done: n, total } : null);
				for (const e of this.entries.values()) this.paintFound(e);
			}
		}
		panel.setResults(query, this.hits, null);
		for (const e of this.entries.values()) this.paintFound(e);
	}

	/** A page's text runs, read once (shared with the text tool's runs when already loaded). */
	private async pageText(n: number): Promise<TextBox[]> {
		const known = this.pageTexts.get(n) ?? [...this.entries.values()].find((e) => e.n === n && !e.blankId)?.text;
		if (known) return known;
		let boxes: TextBox[] = [];
		try {
			const pdf = this.pdf;
			if (pdf) {
				const page = await pdf.getPage(n);
				const content = await page.getTextContent();
				boxes = textBoxes(content.items, page.getViewport({ scale: 1 }).transform);
			}
		} catch (err) {
			console.warn("Inkwell: could not read text of page", n, err);
		}
		this.pageTexts.set(n, boxes);
		return boxes;
	}

	/** Scrolls the reader to search result `i` and marks it as the current one. */
	private async openHit(i: number): Promise<void> {
		const hit = this.hits[i];
		if (!hit) return;
		const before = this.hits[this.currentHit]?.page;
		this.currentHit = i;
		this.searchPanel?.setCurrent(i);
		for (const e of this.entries.values()) if (e.n === hit.page || e.n === before) this.paintFound(e);
		await this.scrollToPagePoint(hit.page, hit.rects[0], hit.rects[1]);
	}

	/** Shows point (x, y) of page `n` (page units); false while the reader is not ready yet, so the caller can retry. */
	revealPoint(n: number, x: number, y: number): boolean {
		if (!this.loaded || !this.entryFor(n)) return false;
		void this.scrollToPagePoint(n, x, y);
		return true;
	}

	/** Scrolls the reader so point (x, y) of page `n` (page units) is a third of the way down, and in view sideways. */
	private async scrollToPagePoint(n: number, x: number, y: number): Promise<void> {
		const e = this.entryFor(n);
		const size = await this.pageSize(n);
		const sc = this.scroller();
		if (!e || !size || !sc) return;
		const paper = (e.pageEl.querySelector<HTMLElement>(PAPER_SELECTOR) ?? e.pageEl).getBoundingClientRect();
		const k = paper.height / size.height;
		const view = sc.getBoundingClientRect();
		sc.scrollTop += paper.top + y * k - (view.top + view.height / 3);
		const px = paper.left + x * k;
		if (px < view.left + 16 || px > view.right - 16) sc.scrollLeft += px - (view.left + view.width / 3);
	}

	// ----- Clip windows: a region of a page in a floating window -----

	/** Holds the clip windows; outside Inkwell's UI layer, so they stay while Inkwell is hidden for reading. */
	private clipLayer: HTMLElement | null = null;
	private clips: ClipWindow[] = [];
	/** Stacking order of the clip windows (the last touched one is in front). */
	private clipZ = 1;
	/** The see-through sheet catching the drag while choosing a region. */
	private clipOverlay: HTMLElement | null = null;
	private clipKeys: ((e: KeyboardEvent) => void) | null = null;

	/** Starts choosing a region (the toolbar button), or stops when already choosing. */
	private toggleClipMode(): void {
		if (this.clipOverlay) this.exitClipMode();
		else this.enterClipMode();
	}

	private enterClipMode(): void {
		if (this.hidden || this.clipOverlay) return;
		this.closeEditor();
		this.hideSelectionPopover();
		const overlay = this.uiEl.createDiv({ cls: "inkwell-clip-overlay" });
		overlay.createDiv({ cls: "inkwell-clip-hint", text: t("clipHint") });
		this.clipOverlay = overlay;
		this.toolbar.setButtonActive("clip", true);

		let start: { id: number; x: number; y: number } | null = null;
		let box: HTMLElement | null = null;
		const ui = () => this.uiEl.getBoundingClientRect();
		overlay.addEventListener("pointerdown", (e) => {
			if (e.button !== 0 || start) return;
			start = { id: e.pointerId, x: e.clientX, y: e.clientY };
			overlay.setPointerCapture(e.pointerId);
			box = overlay.createDiv({ cls: "inkwell-clip-selection" });
			e.preventDefault();
		});
		overlay.addEventListener("pointermove", (e) => {
			if (!start || !box || e.pointerId !== start.id) return;
			const r = rectFromPoints(start.x, start.y, e.clientX, e.clientY);
			const u = ui();
			box.style.left = `${r.x - u.left}px`;
			box.style.top = `${r.y - u.top}px`;
			box.style.width = `${r.w}px`;
			box.style.height = `${r.h}px`;
		});
		const finish = (e: PointerEvent) => {
			if (!start || e.pointerId !== start.id) return;
			const sel = rectFromPoints(start.x, start.y, e.clientX, e.clientY);
			start = null;
			box?.remove();
			box = null;
			if (e.type === "pointercancel") return;
			void this.clipSelection(sel).then((made) => {
				if (made) this.exitClipMode();
			});
		};
		overlay.addEventListener("pointerup", finish);
		overlay.addEventListener("pointercancel", finish);
		// The wheel still scrolls the reader underneath.
		overlay.addEventListener(
			"wheel",
			(e) => {
				const sc = this.scroller();
				if (!sc) return;
				e.preventDefault();
				sc.scrollBy({ left: e.deltaX, top: e.deltaY });
			},
			{ passive: false },
		);
		this.clipKeys = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			this.exitClipMode();
		};
		this.root.ownerDocument.addEventListener("keydown", this.clipKeys, true);
	}

	private exitClipMode(): void {
		this.clipOverlay?.remove();
		this.clipOverlay = null;
		if (this.clipKeys) this.root.ownerDocument.removeEventListener("keydown", this.clipKeys, true);
		this.clipKeys = null;
		this.toolbar?.setButtonActive("clip", false);
	}

	/** Opens a window for the region selected on screen; false when it was not on a PDF page. */
	private async clipSelection(sel: Rect): Promise<boolean> {
		const cx = sel.x + sel.w / 2;
		const cy = sel.y + sel.h / 2;
		for (const e of this.entries.values()) {
			if (e.blankId) continue;
			const paperEl = e.pageEl.querySelector<HTMLElement>(PAPER_SELECTOR) ?? e.pageEl;
			const p = paperEl.getBoundingClientRect();
			if (cx < p.left || cx > p.right || cy < p.top || cy > p.bottom) continue;
			const size = await this.pageSize(e.n);
			if (!size) return false;
			const paper = { x: p.left, y: p.top, w: p.width, h: p.height };
			const region = selectionToRegion(sel, paper, size.width, size.height);
			if (!region) return false;
			this.openClip(e.n, region, sel, p.width / size.width);
			return true;
		}
		return false;
	}

	/** A new window showing `region` of page `n`, placed next to where it was selected. */
	private openClip(n: number, region: Rect, sel: Rect, onScreenScale: number): void {
		if (!this.clipLayer) {
			this.clipLayer = this.root.createDiv({ cls: "inkwell-clip-layer" });
		}
		const layer = this.clipLayer;
		const lr = layer.getBoundingClientRect();
		// As big as it was on screen (a little bigger for small regions), within most of the reader.
		const size = fitSize(region.w, region.h, Math.max(onScreenScale, 1), lr.width * 0.6, (lr.height - TOOLBAR_ROOM) * 0.7);
		const left = Math.max(8, Math.min(sel.x + sel.w + 16 - lr.left, lr.width - size.w - 8));
		const top = Math.max(8, Math.min(sel.y - lr.top, lr.height - size.h - 32 - TOOLBAR_ROOM));
		const saved = this.host.loadLocal(CLIP_OPACITY_KEY);
		const opacity = typeof saved === "number" && saved >= 0.2 && saved <= 1 ? saved : 1;
		const win = new ClipWindow(layer, n, region, { left, top, width: size.w, opacity }, {
			render: (page, r, cssWidth) => this.renderRegion(page, r, cssWidth),
			saveOpacity: (v) => this.host.saveLocal(CLIP_OPACITY_KEY, v),
			popOut: (w) => {
				const box = w.el.getBoundingClientRect();
				void this.host.popOutClip(this.file.path, w.page, w.region, box.width, box.height).then((opened) => {
					if (opened) {
						w.destroy();
						this.clips = this.clips.filter((c) => c !== w);
					}
				});
			},
			locate: (page, r) => void this.scrollToPagePoint(page, r.x, r.y),
			focus: (w) => {
				w.el.style.zIndex = String(++this.clipZ);
			},
			close: (w) => {
				w.destroy();
				this.clips = this.clips.filter((c) => c !== w);
			},
		});
		win.el.style.zIndex = String(++this.clipZ);
		this.clips.push(win);
	}

	/** Region `r` of page `n` (page units) drawn `cssWidth` CSS pixels wide, sharp on high-density screens. */
	private async renderRegion(n: number, r: Rect, cssWidth: number): Promise<HTMLCanvasElement | null> {
		const pdf = this.pdf;
		if (!pdf) return null;
		return renderRegion(pdf, n, r, cssWidth, this.root.ownerDocument, Math.min(3, this.win.devicePixelRatio || 1));
	}

	// ----- Chapters and previews for search results -----

	private sections: Promise<Section[]> | null = null;

	/** The PDF's outline as sections in page order, read once ([] when it has none). */
	private outlineSections(): Promise<Section[]> {
		const pdf = this.pdf;
		if (!pdf) return Promise.resolve([]);
		this.sections ??= readOutline(pdf).then(flattenOutline);
		return this.sections;
	}

	private preview: HTMLElement | null = null;
	private previewIndex = -1;
	private previewShowTimer: number | null = null;
	private previewHideTimer: number | null = null;
	/** Rendered pages for previews, most recently used last. */
	private readonly pageImages = new Map<number, Promise<HTMLCanvasElement | null>>();

	/** The pointer rests on a result: show its preview after a moment (not while just passing over rows). */
	private schedulePreview(i: number, row: HTMLElement): void {
		if (this.previewHideTimer !== null) window.clearTimeout(this.previewHideTimer);
		this.previewHideTimer = null;
		if (this.previewShowTimer !== null) window.clearTimeout(this.previewShowTimer);
		this.previewShowTimer = window.setTimeout(
			() => {
				this.previewShowTimer = null;
				void this.showPreview(i, row);
			},
			this.preview ? 60 : 160,
		);
	}

	private scheduleHidePreview(): void {
		if (this.previewShowTimer !== null) window.clearTimeout(this.previewShowTimer);
		this.previewShowTimer = null;
		if (this.previewHideTimer !== null) window.clearTimeout(this.previewHideTimer);
		this.previewHideTimer = window.setTimeout(() => this.hidePreview(), 300);
	}

	private hidePreview(): void {
		for (const timer of [this.previewShowTimer, this.previewHideTimer]) if (timer !== null) window.clearTimeout(timer);
		this.previewShowTimer = null;
		this.previewHideTimer = null;
		this.preview?.remove();
		this.preview = null;
		this.previewIndex = -1;
	}

	/**
	 * A scrollable view of the page around search result `i`, beside the
	 * search panel, with the page's matches highlighted. Click it to go there.
	 */
	private async showPreview(i: number, row: HTMLElement): Promise<void> {
		const hit = this.hits[i];
		const panel = this.searchPanel?.el;
		const size = hit ? await this.pageSize(hit.page) : null;
		if (!hit || !panel || !size || !this.searchPanel) return;
		this.previewIndex = i;
		const room = this.floatRoom();
		const w = Math.min(PREVIEW_WIDTH, room.w - 24);
		let h = Math.min(PREVIEW_HEIGHT, room.h - 16);
		if (!this.preview) {
			const pv = this.uiEl.createDiv({ cls: "inkwell-search-preview" });
			pv.addEventListener("pointerenter", () => {
				if (this.previewHideTimer !== null) window.clearTimeout(this.previewHideTimer);
				this.previewHideTimer = null;
			});
			pv.addEventListener("pointerleave", () => this.scheduleHidePreview());
			pv.addEventListener("click", () => {
				const index = this.previewIndex;
				this.hidePreview();
				if (index >= 0) void this.openHit(index);
			});
			pv.createDiv({ cls: "inkwell-search-preview-label" });
			pv.createDiv({ cls: "inkwell-search-preview-scroll" });
			this.preview = pv;
		}
		const pv = this.preview;
		// Beside the panel (on its left when there is room), level with the row.
		const onLeft = panel.offsetLeft - w - 10;
		const onRight = panel.offsetLeft + panel.offsetWidth + 10;
		const left = onLeft >= 8 ? onLeft : Math.min(onRight, room.w - w - 8);
		const ui = this.uiEl.getBoundingClientRect();
		const r = row.getBoundingClientRect();
		let top = Math.max(8, Math.min(r.top + r.height / 2 - ui.top - h / 2, room.h - h));
		if (onLeft < 8 && onRight + w > room.w - 8) {
			// No room on either side (a narrow pane): below or above the row, which stays readable.
			const above = r.top - ui.top - 14;
			const below = room.h - (r.bottom - ui.top) - 6;
			h = Math.min(h, Math.max(above, below));
			top = below >= above ? r.bottom - ui.top + 6 : r.top - ui.top - 6 - h;
		}
		pv.style.width = `${w}px`;
		pv.style.height = `${h}px`;
		pv.style.left = `${Math.max(8, left)}px`;
		pv.style.top = `${top}px`;
		pv.querySelector(".inkwell-search-preview-label")?.setText(t("searchPreviewLabel", { page: hit.page }));

		const scroll = pv.querySelector<HTMLElement>(".inkwell-search-preview-scroll");
		if (!scroll) return;
		const cssW = w - 2;
		const cssH = (cssW * size.height) / size.width;
		let sheet = scroll.querySelector<HTMLElement>(".inkwell-search-preview-page");
		if (!sheet || sheet.dataset.page !== String(hit.page)) {
			scroll.empty();
			sheet = scroll.createDiv({ cls: "inkwell-search-preview-page", attr: { "data-page": String(hit.page) } });
			sheet.style.height = `${cssH}px`;
			const page = hit.page;
			void this.pageImage(page, cssW).then((canvas) => {
				// Still showing this page?
				if (!sheet?.isConnected || sheet.dataset.page !== String(page)) return;
				if (canvas) sheet.prepend(canvas);
				else sheet.createDiv({ cls: "inkwell-search-preview-failed", text: t("searchPreviewFailed") });
			});
		}
		// Highlights: every match on the page, this one stronger.
		sheet.querySelectorAll(".inkwell-found").forEach((el) => el.remove());
		const pct = (v: number, of: number) => `${(v / of) * 100}%`;
		this.hits.forEach((other, j) => {
			if (other.page !== hit.page) return;
			for (let k = 0; k + 3 < other.rects.length; k += 4) {
				const box = sheet?.createDiv({ cls: j === i ? "inkwell-found is-current" : "inkwell-found" });
				if (!box) return;
				box.style.left = pct(other.rects[k], size.width);
				box.style.top = pct(other.rects[k + 1], size.height);
				box.style.width = pct(other.rects[k + 2], size.width);
				box.style.height = pct(other.rects[k + 3], size.height);
			}
		});
		// The match a third of the way down; the rest of the page scrolls.
		const k = cssW / size.width;
		scroll.scrollTop = Math.max(0, hit.rects[1] * k - (h - 28) / 3);
	}

	/** Page `n` drawn at `cssWidth` CSS pixels wide (sharp on high-density screens), cached for a few pages. */
	private pageImage(n: number, cssWidth: number): Promise<HTMLCanvasElement | null> {
		const known = this.pageImages.get(n);
		if (known) {
			this.pageImages.delete(n);
			this.pageImages.set(n, known);
			return known;
		}
		const pdf = this.pdf;
		const job = (async () => {
			if (!pdf) return null;
			try {
				const page = await pdf.getPage(n);
				const base = page.getViewport({ scale: 1 });
				const ratio = Math.min(2, this.win.devicePixelRatio || 1);
				const viewport = page.getViewport({ scale: (cssWidth * ratio) / base.width });
				const canvas = this.root.ownerDocument.createElement("canvas");
				canvas.width = Math.ceil(viewport.width);
				canvas.height = Math.ceil(viewport.height);
				canvas.className = "inkwell-search-preview-canvas";
				const ctx = canvas.getContext("2d");
				if (!ctx) return null;
				await page.render({ canvasContext: ctx, viewport }).promise;
				return canvas;
			} catch (err) {
				console.warn("Inkwell: could not draw page", n, err);
				return null;
			}
		})();
		this.pageImages.set(n, job);
		while (this.pageImages.size > PREVIEW_CACHE) {
			const oldest = this.pageImages.keys().next().value;
			if (oldest === undefined) break;
			this.pageImages.delete(oldest);
		}
		return job;
	}

	/** Draws the search matches of a page over its paper box (only while searching). */
	private paintFound(e: PageEntry): void {
		const size = this.sizes.get(e.n);
		const mine = e.blankId || !size ? [] : this.hits.map((h, i) => ({ h, i })).filter(({ h }) => h.page === e.n);
		const paper = e.paper;
		if (!mine.length || !paper || !size) {
			e.found?.remove();
			e.found = null;
			return;
		}
		if (!e.found) e.found = paper.ownerDocument.createElement("div");
		const layer = e.found;
		layer.className = "inkwell-found-layer";
		if (layer.parentElement !== paper) paper.appendChild(layer);
		layer.empty();
		const pct = (v: number, of: number) => `${(v / of) * 100}%`;
		for (const { h, i } of mine) {
			for (let j = 0; j + 3 < h.rects.length; j += 4) {
				const r = layer.createDiv({ cls: i === this.currentHit ? "inkwell-found is-current" : "inkwell-found" });
				r.style.left = pct(h.rects[j], size.width);
				r.style.top = pct(h.rects[j + 1], size.height);
				r.style.width = pct(h.rects[j + 2], size.width);
				r.style.height = pct(h.rects[j + 3], size.height);
			}
		}
	}

	private refreshPanel(): void {
		this.panel?.setEntries(listMarks(this.doc), this.editor?.markId ?? null);
	}

	/**
	 * Shows a mark asked for by a link (from an annotation note). Returns false
	 * while the reader or the ink is not ready yet, so the caller can try again.
	 */
	revealMarkFromLink(page: number, id: string): boolean {
		if (!this.loaded || !this.entryFor(page)) return false;
		if (!this.findMark(page, id)) {
			new Notice(t("noteLinkMarkGone"));
			this.entryFor(page)?.pageEl.scrollIntoView({ block: "start" });
		} else if (this.hidden) this.entryFor(page)?.pageEl.scrollIntoView({ block: "start" });
		else this.revealMark(page, id);
		return true;
	}

	/** Scrolls the reader to a mark and opens its editor. */
	private revealMark(page: number, id: string): void {
		const e = this.entryFor(page);
		if (!e) return;
		e.pageEl.scrollIntoView({ block: "center" });
		let tries = 0;
		const tryOpen = () => {
			const layer = this.entryFor(page)?.layer;
			if (layer || tries++ > 20) {
				const box = this.markClientBox(page, id);
				const sc = this.scroller();
				if (box && sc) {
					const view = sc.getBoundingClientRect();
					sc.scrollTop += box.top - (view.top + view.height / 3);
				}
				this.openEditor(page, id, false);
			} else this.win.requestAnimationFrame(tryOpen);
		};
		this.win.requestAnimationFrame(tryOpen);
	}

	/** "> quoted text" followed by a link that opens the PDF at this page. */
	private quoteWithLink(text: string, page: number): string {
		const quote = text
			.split("\n")
			.map((line) => `> ${line}`)
			.join("\n");
		const link = this.host.app.fileManager.generateMarkdownLink(
			this.file,
			"",
			`#page=${page}`,
			t("pageLinkAlias", { name: this.file.basename, page }),
		);
		return `${quote}\n>\n> ${link}`;
	}

	private async copy(text: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(text);
			new Notice(t("copied"));
		} catch (e) {
			new Notice(t("copyFailed", { reason: (e as Error).message }));
		}
	}

	// ----- Editing -----

	private updateToolbar(): void {
		const e = [...this.entries.values()].find((x) => x.layer);
		this.toolbar.update({
			canUndo: this.history.canUndo(),
			canRedo: this.history.canRedo(),
			previewScale: e?.layer?.previewScale,
		});
	}

	private applyPageInk(key: string, ink: PageInk): void {
		this.doc = withPageInk(this.doc, key, ink);
		const e = this.entryForKey(key);
		if (e?.layer) e.layer.setInk(ink);
		else e?.pageEl.scrollIntoView({ block: "center" });
		this.markDirty();
		this.refreshPanel();
	}

	undo(): void {
		if (!this.canEdit()) return;
		this.closeEditor();
		const step = this.history.undo((n) => pageInk(this.doc, n));
		if (step) this.applyPageInk(step.page, step.ink);
	}

	redo(): void {
		if (!this.canEdit()) return;
		this.closeEditor();
		const step = this.history.redo((n) => pageInk(this.doc, n));
		if (step) this.applyPageInk(step.page, step.ink);
	}

	private clearCurrentPage(): void {
		if (!this.canEdit()) return;
		this.closeEditor();
		const n = this.currentPage();
		const ink = pageInk(this.doc, n);
		if (ink.strokes.length === 0) return;
		const all = [...ink.strokes];
		this.history.record(String(n), { kind: "erase", strokes: all });
		this.applyPageInk(
			String(n),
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
		if (this.saving || !this.dirty || this.blockedByError) return;
		this.saving = true;
		this.dirty = false;
		let failed = false;
		const path = this.path;
		try {
			const merged = await this.host.pdfStore.save(path, this.doc);
			if (path === this.path) this.adopt(mergePdfDocs(this.doc, merged));
		} catch (e) {
			this.dirty = true;
			failed = true;
			if (e instanceof InkFormatError) {
				this.blockedByError = true;
				try {
					const copy = await this.host.pdfStore.writeRecovery(path, this.doc);
					new Notice(t("recoveryNotice", { path, copy }));
				} catch (e2) {
					new Notice(t("recoveryFailed", { reason: (e2 as Error).message }));
				}
			} else {
				new Notice(t("saveFailedNotice", { path, reason: (e as Error).message }));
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
		for (const e of this.entries.values()) {
			if (!e.layer) continue;
			const b = pageInk(next, e.key);
			if (!sameInk(pageInk(before, e.key), b)) e.layer.setInk(b);
		}
		const ed = this.editor;
		if (ed) {
			const mark = this.findMark(ed.pageNumber, ed.markId);
			if (mark) ed.update(mark);
			else {
				this.editBefore = null;
				this.closeEditor();
			}
		}
		this.refreshPanel();
		// Blank pages may have been added or removed on another device.
		if (JSON.stringify(before.blanks) !== JSON.stringify(next.blanks)) this.scan();
	}

	/** Called by the plugin when the ink file changed on disk (sync, another pane, or our own save). */
	async onExternalChange(): Promise<void> {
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
		}
		const merged = mergePdfDocs(this.doc, disk);
		if (!samePdfContent(merged, disk)) this.markDirty();
		this.adopt(merged);
	}

	/** Called by the plugin when this PDF was renamed or moved. */
	async handlePdfRenamed(file: TFile): Promise<void> {
		if (this.dirty) await this.save();
		this.host.detachView(this);
		this.file = file;
		this.path = this.host.inkPathFor(file.path);
		this.doc = { ...this.doc, pdf: file.path };
		this.host.attachView(this);
	}

	get pdfPath(): string {
		return this.file.path;
	}

	/** Writes any unsaved ink now (before ink files are moved). */
	async flush(): Promise<void> {
		if (this.dirty) await this.save();
	}

	/** The ink file was moved (the storage location setting changed). */
	setInkPath(path: string): void {
		if (path === this.path) return;
		this.host.detachView(this);
		this.path = path;
		this.host.attachView(this);
	}
}

function elementOf(node: Node | null): Element | null {
	if (!node) return null;
	return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}
