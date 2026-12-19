import { App, ItemView, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { Rect } from "./floating";
import { t } from "./i18n";
import { openPdfDocument, PdfDocument, renderRegion } from "./pdfjs";

export const CLIP_VIEW_TYPE = "inkwell-clip";

/** What a clip view shows: a region of a PDF page (page units at scale 1). */
export interface ClipViewState {
	pdf: string;
	page: number;
	region: Rect;
}

export interface ClipViewHost {
	app: App;
	/** Show the PDF at this point (page units) in the main window. */
	revealPdfPoint(path: string, page: number, x: number, y: number): Promise<void>;
}

function isClipState(v: unknown): v is ClipViewState {
	if (typeof v !== "object" || v === null) return false;
	const s = v as Record<string, unknown>;
	const r = s.region as Record<string, unknown> | undefined;
	const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
	return (
		typeof s.pdf === "string" &&
		num(s.page) &&
		typeof r === "object" &&
		r !== null &&
		num(r.x) &&
		num(r.y) &&
		num(r.w) &&
		num(r.h) &&
		(r.w as number) > 0 &&
		(r.h as number) > 0
	);
}

/**
 * A region of a PDF page in a tab of its own, made for Obsidian's pop-out
 * windows: a real window that can go on another screen. The picture fills
 * the window (keeping its shape) and is redrawn sharp when the window is
 * resized. Double-click it to go to that place in the PDF.
 */
export class ClipView extends ItemView {
	private clip: ClipViewState | null = null;
	private pdf: PdfDocument | null = null;
	private pdfPath = "";
	private renderTimer: number | null = null;
	private renderGen = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly host: ClipViewHost,
	) {
		super(leaf);
	}

	getViewType(): string {
		return CLIP_VIEW_TYPE;
	}

	getDisplayText(): string {
		if (!this.clip) return t("clipTool");
		const name = this.clip.pdf.split("/").pop()?.replace(/\.pdf$/i, "") ?? this.clip.pdf;
		return `${name} · ${t("pageN", { page: this.clip.page })}`;
	}

	getIcon(): string {
		return "crop";
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		if (isClipState(state)) {
			this.clip = { pdf: state.pdf, page: state.page, region: { ...state.region } };
			this.scheduleRender(0);
		}
		await super.setState(state, result);
	}

	getState(): Record<string, unknown> {
		return this.clip ? { ...this.clip, region: { ...this.clip.region } } : {};
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("inkwell-clip-view");
		this.contentEl.setAttr("title", t("clipViewHint"));
		this.registerDomEvent(this.contentEl, "dblclick", () => {
			const c = this.clip;
			if (c) void this.host.revealPdfPoint(c.pdf, c.page, c.region.x, c.region.y);
		});
	}

	async onClose(): Promise<void> {
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		this.renderGen++;
		if (this.pdf) await this.pdf.destroy();
		this.pdf = null;
	}

	onResize(): void {
		this.scheduleRender(150);
	}

	private scheduleRender(delay: number): void {
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null;
			void this.render();
		}, delay);
	}

	/** Fits the region into the view and draws it at that size. */
	private async render(): Promise<void> {
		const clip = this.clip;
		if (!clip) return;
		const gen = ++this.renderGen;
		const el = this.contentEl;
		const file = this.app.vault.getAbstractFileByPath(clip.pdf);
		if (!(file instanceof TFile)) {
			el.empty();
			el.createDiv({ cls: "inkwell-search-preview-failed", text: t("noteLinkPdfMissing", { path: clip.pdf }) });
			return;
		}
		if (!this.pdf || this.pdfPath !== clip.pdf) {
			if (this.pdf) await this.pdf.destroy();
			this.pdf = await openPdfDocument(this.app, file);
			this.pdfPath = clip.pdf;
		}
		const r = clip.region;
		const availW = Math.max(40, el.clientWidth - 16);
		const availH = Math.max(40, el.clientHeight - 16);
		const k = Math.min(availW / r.w, availH / r.h);
		const cssW = r.w * k;
		const win = el.ownerDocument.defaultView ?? window;
		const canvas = await renderRegion(this.pdf, clip.page, r, cssW, el.ownerDocument, Math.min(3, win.devicePixelRatio || 1));
		if (gen !== this.renderGen) return;
		el.empty();
		if (!canvas) {
			el.createDiv({ cls: "inkwell-search-preview-failed", text: t("searchPreviewFailed") });
			return;
		}
		canvas.addClass("inkwell-clip-view-canvas");
		canvas.style.width = `${Math.round(cssW)}px`;
		canvas.style.height = `${Math.round(r.h * k)}px`;
		el.appendChild(canvas);
	}
}
