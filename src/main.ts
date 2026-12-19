import {
	Editor,
	FileView,
	getLanguage as getAppLanguage,
	ItemView,
	MarkdownView,
	Menu,
	moment,
	normalizePath,
	Notice,
	Platform,
	Plugin,
	TAbstractFile,
	TFile,
	WorkspaceLeaf,
} from "obsidian";
import {
	appendBlock,
	blockText,
	CODE_BLOCK_LANGUAGE,
	joinVaultPath,
	newCanvasFileName,
	newNoteBaseName,
	parseBlock,
	uniqueNotePath,
} from "./codeblock";
import { resolveLanguage, setLanguage, t } from "./i18n";
import { InkCanvasView } from "./InkCanvasView";
import { attachmentPath } from "./exportFiles";
import { createDoc, InkDoc } from "./model";
import { PdfAnnotator } from "./PdfAnnotator";
import {
	attachmentFolderFor,
	parsePdfDoc,
	pdfInkPath,
	pdfInkPathIn,
	PdfInkDoc,
	serializePdfDoc,
} from "./pdfModel";
import { LEGACY_PDF_VIEW_TYPE, LegacyPdfView } from "./LegacyPdfView";
import { InkwellSettings, InkwellSettingTab, sanitizeSettings } from "./settings";
import { canvasCodec, ensureParentFolder, InkStore, pdfCodec } from "./store";
import { isImagePath } from "./objects";
import { configureImages, forgetImage } from "./ui/objectRender";
import { showNote, showPdf, writeAnnotationNote } from "./annotationExport";
import { createPdfDoc } from "./pdfModel";
import { CLIP_VIEW_TYPE, ClipView } from "./ClipView";
import type { Rect } from "./floating";

const ICON = "pencil";

/** Anything showing an ink file that must hear about changes to it. */
interface WatchedView {
	path: string;
	onExternalChange(): Promise<void>;
}

/** Obsidian's language code. getLanguage() exists from Obsidian 1.8.7; older versions set moment's locale. */
function appLanguage(): string {
	try {
		if (typeof getAppLanguage === "function") return getAppLanguage();
	} catch {
		// Fall through to moment.
	}
	return moment.locale() || "en";
}

function isPdf(file: TAbstractFile | null | undefined): file is TFile {
	return file instanceof TFile && file.extension.toLowerCase() === "pdf";
}

export default class InkwellPlugin extends Plugin {
	settings!: InkwellSettings;
	store!: InkStore<InkDoc>;
	pdfStore!: InkStore<PdfInkDoc>;
	private readonly views = new Map<string, Set<WatchedView>>();
	private readonly canvases = new Set<InkCanvasView>();
	/** Inkwell attached to each open tab of Obsidian's PDF reader. */
	private readonly annotators = new Map<FileView, PdfAnnotator>();
	/** Buttons added to note and PDF headers, so they can be removed again. */
	private readonly headerButtons = new Map<ItemView, HTMLElement>();

	async onload(): Promise<void> {
		await this.loadSettings();
		// Pictures placed on canvases and PDFs are vault files, loaded through Obsidian.
		configureImages((src) => {
			const f = this.app.vault.getAbstractFileByPath(src);
			return f instanceof TFile ? this.app.vault.getResourcePath(f) : null;
		});
		this.registerEvent(
			this.app.vault.on("modify", (f) => {
				if (isImagePath(f.path)) forgetImage(f.path);
			}),
		);
		this.store = new InkStore(this.app, canvasCodec);
		this.pdfStore = new InkStore(this.app, pdfCodec);

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, el, ctx) => {
			const { file } = parseBlock(source);
			if (!file) {
				el.createDiv({ cls: "inkwell-message is-error", text: t("blockMissingFile") });
				return;
			}
			ctx.addChild(new InkCanvasView(el, this, normalizePath(file), ctx.sourcePath));
		});

		// PDFs are annotated right in Obsidian's own reader.
		this.app.workspace.onLayoutReady(() => this.syncAnnotators());
		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncAnnotators()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.syncAnnotators()));
		// Tabs saved by an earlier version that had its own PDF view reopen in the reader.
		this.registerView(LEGACY_PDF_VIEW_TYPE, (leaf) => new LegacyPdfView(leaf));
		// A clip of a PDF page in a window of its own (pop-out windows can go on another screen).
		this.registerView(CLIP_VIEW_TYPE, (leaf) => new ClipView(leaf, this));

		// Left sidebar button: a small menu with every action.
		this.addRibbonIcon(ICON, "Inkwell", (evt) => this.showRibbonMenu(evt));

		// Buttons in the header of open notes and PDFs.
		this.app.workspace.onLayoutReady(() => this.refreshHeaderButtons());
		this.registerEvent(this.app.workspace.on("layout-change", () => this.refreshHeaderButtons()));
		this.register(() => this.removeHeaderButtons());

		// Right-click / long-press menu in the editor.
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, info) => {
				menu.addItem((item) =>
					item
						.setTitle(t("insertCanvas"))
						.setIcon(ICON)
						.onClick(() => this.insertAtCursor(editor, info.file?.path ?? "")),
				);
			}),
		);

		// Commands stay available for people who prefer the command palette or hotkeys.
		this.addCommand({
			id: "insert-canvas",
			name: t("insertCanvas"),
			editorCallback: (editor, ctx) => this.insertAtCursor(editor, ctx.file?.path ?? ""),
		});
		this.addCommand({
			id: "new-handwriting-note",
			name: t("newNote"),
			callback: () => this.createHandwritingNote(),
		});
		this.addCommand({
			id: "toggle-pdf-tools",
			name: t("togglePdfTools"),
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(FileView);
				const annotator = view ? this.annotators.get(view) : undefined;
				if (!annotator) return false;
				if (!checking) this.togglePdfTools(annotator);
				return true;
			},
		});
		this.addCommand({
			id: "search-pdf",
			name: t("searchPdfCommand"),
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(FileView);
				const annotator = view ? this.annotators.get(view) : undefined;
				if (!annotator || annotator.isHidden()) return false;
				if (!checking) annotator.openSearch();
				return true;
			},
		});
		this.addCommand({
			id: "export-annotation-note",
			name: t("exportNoteCommand"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!isPdf(file)) return false;
				if (!checking) void this.exportAnnotationNote(file);
				return true;
			},
		});
		// Right-click a PDF in the file list.
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!isPdf(file)) return;
				menu.addItem((item) =>
					item
						.setTitle(t("exportNoteCommand"))
						.setIcon("file-text")
						.onClick(() => void this.exportAnnotationNote(file, false)),
				);
			}),
		);
		// "Open in PDF" links in annotation notes: obsidian://inkwell?pdf=…&page=…&mark=…
		this.registerObsidianProtocolHandler("inkwell", (params) => void this.openMarkFromLink(params));
		// Annotation note callouts take their mark's color, written as "[!inkwell|ffb300]".
		this.registerMarkdownPostProcessor((el) => {
			el.querySelectorAll<HTMLElement>('.callout[data-callout^="inkwell"]').forEach((callout) => {
				const meta = callout.getAttribute("data-callout-metadata") ?? "";
				const removed = callout.getAttribute("data-callout") === "inkwell-removed";
				const n = parseInt(/^[0-9a-f]{6}$/i.test(meta) ? meta : removed ? "8c8c8c" : "ffb300", 16);
				const rgb = `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
				// Older Obsidian versions want bare "r, g, b" numbers here, newer ones a whole color.
				const bare = /^\s*\d+\s*,/.test(getComputedStyle(document.body).getPropertyValue("--callout-default"));
				callout.style.setProperty("--callout-color", bare ? rgb : `rgb(${rgb})`);
			});
		});

		const changed = (file: TAbstractFile) => {
			if (!(file instanceof TFile)) return;
			const views = this.views.get(file.path);
			if (views) for (const v of views) void v.onExternalChange();
		};
		this.registerEvent(this.app.vault.on("modify", changed));
		// The first ink for an open PDF can also arrive as a new file (from another device).
		this.app.workspace.onLayoutReady(() => this.registerEvent(this.app.vault.on("create", changed)));
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (isPdf(file)) void this.onPdfRenamed(file, oldPath);
			}),
		);

		this.addSettingTab(new InkwellSettingTab(this.app, this));
	}

	// ----- Registry of open views per ink file -----

	attachView(view: WatchedView): void {
		let set = this.views.get(view.path);
		if (!set) {
			set = new Set();
			this.views.set(view.path, set);
		}
		set.add(view);
		if (view instanceof InkCanvasView) this.canvases.add(view);
	}

	detachView(view: WatchedView): void {
		const set = this.views.get(view.path);
		if (set) {
			set.delete(view);
			if (set.size === 0) this.views.delete(view.path);
		}
		if (view instanceof InkCanvasView) this.canvases.delete(view);
	}

	/** Attaches Inkwell to every open PDF tab, and detaches it from closed or changed ones. */
	private syncAnnotators(): void {
		const open = new Set<FileView>();
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const view = leaf.view;
			if (!(view instanceof FileView) || !isPdf(view.file)) continue;
			open.add(view);
			const current = this.annotators.get(view);
			if (current && current.file === view.file) continue;
			if (current) this.removeChild(current);
			const annotator = new PdfAnnotator(view, this, view.file);
			this.annotators.set(view, this.addChild(annotator));
			if (!this.settings.showPdfTools) annotator.setHidden(true);
		}
		for (const [view, annotator] of [...this.annotators]) {
			if (!open.has(view)) {
				this.removeChild(annotator);
				this.annotators.delete(view);
			}
		}
	}

	private togglePdfTools(annotator: PdfAnnotator): void {
		const hide = !annotator.isHidden();
		for (const a of this.annotators.values()) a.setHidden(hide);
		this.settings.showPdfTools = !hide;
		void this.saveSettings();
	}

	// ----- UI entry points -----

	private showRibbonMenu(evt: MouseEvent): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const active = this.app.workspace.getActiveFile();
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle(view?.file ? t("ribbonInsertInto", { name: view.file.basename }) : t("ribbonNoNote"))
				.setIcon(ICON)
				.setDisabled(!view?.file)
				.onClick(() => {
					if (view) void this.insertIntoView(view);
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle(t("newNote"))
				.setIcon("file-plus")
				.onClick(() => this.createHandwritingNote()),
		);
		const pdfView = this.app.workspace.getActiveViewOfType(FileView);
		const annotator = pdfView ? this.annotators.get(pdfView) : undefined;
		if (annotator && isPdf(active)) {
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle(annotator.isHidden() ? t("showPdfTools") : t("hidePdfTools"))
					.setIcon("file-text")
					.onClick(() => this.togglePdfTools(annotator)),
			);
			menu.addItem((item) =>
				item
					.setTitle(t("exportNoteCommand"))
					.setIcon("file-text")
					.onClick(() => void this.exportAnnotationNote(active)),
			);
		}
		menu.showAtMouseEvent(evt);
	}

	/**
	 * Adds a pencil button to note headers (if enabled in settings) and to
	 * Obsidian's own PDF reader, which opens the PDF in Inkwell.
	 */
	refreshHeaderButtons(): void {
		const open = new Set<ItemView>();
		if (this.settings.showHeaderButton) {
			for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
				const view = leaf.view;
				if (!(view instanceof MarkdownView)) continue;
				open.add(view);
				if (this.headerButtons.has(view)) continue;
				const button = view.addAction(ICON, t("insertCanvas"), () => void this.insertIntoView(view));
				button.addClass("inkwell-header-button");
				this.headerButtons.set(view, button);
			}
		}
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const view = leaf.view;
			if (!(view instanceof FileView)) continue;
			open.add(view);
			if (this.headerButtons.has(view)) continue;
			// Shows or hides Inkwell's toolbar and ink in this reader.
			const button = view.addAction(ICON, t("togglePdfTools"), () => {
				const annotator = this.annotators.get(view);
				if (annotator) this.togglePdfTools(annotator);
			});
			button.addClass("inkwell-header-button");
			this.headerButtons.set(view, button);
		}
		// Remove buttons from views that closed, or that the setting no longer allows.
		for (const [view, button] of [...this.headerButtons]) {
			if (!open.has(view)) {
				button.remove();
				this.headerButtons.delete(view);
			}
		}
	}

	private removeHeaderButtons(): void {
		for (const button of this.headerButtons.values()) button.remove();
		this.headerButtons.clear();
	}

	// ----- Actions -----

	/** Moves the ink file along with a renamed or moved PDF. Ink is never deleted. */
	private async onPdfRenamed(file: TFile, oldPath: string): Promise<void> {
		// Keep per-PDF preferences with the renamed file.
		const i = this.settings.marginPdfs.indexOf(oldPath);
		if (i >= 0) {
			this.settings.marginPdfs[i] = file.path;
			void this.saveSettings();
		}
		const from = this.inkPathFor(oldPath);
		const to = this.inkPathFor(file.path);
		const ink = this.app.vault.getAbstractFileByPath(from);
		if (ink instanceof TFile && from !== to && !this.app.vault.getAbstractFileByPath(to)) {
			try {
				await ensureParentFolder(this.app, to);
				await this.app.vault.rename(ink, to);
				await this.app.vault.process(ink, (data) => {
					try {
						const doc = parsePdfDoc(data);
						return serializePdfDoc({ ...doc, pdf: file.path });
					} catch {
						return data; // Leave a file we cannot read untouched.
					}
				});
			} catch (e) {
				new Notice(t("pdfInkMoveFailed", { reason: (e as Error).message }));
			}
		}
		for (const annotator of this.annotators.values()) {
			if (annotator.path === from) await annotator.handlePdfRenamed(file);
		}
	}

	/**
	 * Creates a new canvas file for the note at `sourcePath` and returns its vault
	 * path, or null after telling the user why not. It goes to Inkwell's folder, or
	 * where Obsidian puts the note's attachments, depending on the settings.
	 */
	private async createCanvasFile(sourcePath: string): Promise<string | null> {
		try {
			const name = newCanvasFileName(new Date());
			const path =
				this.settings.canvasLocation === "attachments"
					? normalizePath(await attachmentPath(this.app, name.replace(/\.json$/, ""), "json", sourcePath))
					: normalizePath(joinVaultPath(this.settings.folder, name));
			const doc = createDoc(this.settings.defaultHeight);
			const paper = this.settings.defaultPaper;
			if (paper.kind !== "blank" || paper.color !== "transparent") doc.paper = { ...paper, changedAt: Date.now() };
			await this.store.create(path, doc);
			return path;
		} catch (e) {
			new Notice(t("createCanvasFailed", { reason: (e as Error).message }));
			return null;
		}
	}

	private async insertAtCursor(editor: Editor, sourcePath: string): Promise<void> {
		const path = await this.createCanvasFile(sourcePath);
		if (!path) return;
		const prefix = editor.getCursor().ch > 0 ? "\n" : "";
		editor.replaceSelection(prefix + blockText(path));
	}

	/** Inserts at the cursor when editing, or at the end of the note in reading view. */
	private async insertIntoView(view: MarkdownView): Promise<void> {
		const file = view.file;
		if (!file) return;
		if (view.getMode() === "source") {
			await this.insertAtCursor(view.editor, file.path);
			return;
		}
		const path = await this.createCanvasFile(file.path);
		if (!path) return;
		await this.app.vault.process(file, (data) => appendBlock(data, blockText(path)));
		new Notice(t("canvasAddedAtEnd"));
	}

	private async createHandwritingNote(): Promise<void> {
		try {
			const active = this.app.workspace.getActiveFile();
			const folder = this.app.fileManager.getNewFileParent(active?.path ?? "");
			const notePath = uniqueNotePath(folder.path, newNoteBaseName(new Date(), t("noteNamePrefix")), (p) =>
				this.app.vault.getAbstractFileByPath(p) !== null,
			);
			// The note exists first, so attachments can be placed relative to it.
			const note = await this.app.vault.create(notePath, "");
			const canvasPath = await this.createCanvasFile(note.path);
			if (!canvasPath) return;
			await this.app.vault.process(note, () => blockText(canvasPath));
			await this.app.workspace.getLeaf("tab").openFile(note);
		} catch (e) {
			new Notice(t("createNoteFailed", { reason: (e as Error).message }));
		}
	}

	/**
	 * Writes a PDF's annotations into its annotation note (created next to the
	 * PDF the first time, updated in place after that) and shows the note,
	 * beside the PDF when asked from its reader.
	 */
	exportAnnotationNote = async (pdf: TFile, beside = true): Promise<void> => {
		try {
			for (const a of this.annotators.values()) if (a.pdfPath === pdf.path) await a.flush();
			const doc = (await this.pdfStore.load(this.inkPathFor(pdf.path))) ?? createPdfDoc(pdf.path);
			const note = await writeAnnotationNote(this.app, pdf, doc, this.settings.annotationNoteLocation);
			if (!note) {
				new Notice(t("noteNothing"));
				return;
			}
			new Notice(t("noteExported", { name: note.path }));
			await showNote(this.app, note, beside);
		} catch (e) {
			new Notice(t("noteExportFailed", { reason: (e as Error).message }));
		}
	};

	/**
	 * Per-device values such as panel positions: Obsidian's local storage for
	 * this vault (not synced, since screens differ between devices).
	 */
	loadLocal = (key: string): unknown => {
		const app = this.app as { loadLocalStorage?: (key: string) => unknown };
		if (typeof app.loadLocalStorage === "function") return this.app.loadLocalStorage(`inkwell-${key}`);
		try {
			const raw = window.localStorage.getItem(`inkwell-${this.app.vault.getName()}-${key}`);
			return raw === null ? null : (JSON.parse(raw) as unknown);
		} catch {
			return null;
		}
	};

	saveLocal = (key: string, value: unknown): void => {
		const app = this.app as { saveLocalStorage?: (key: string, value: unknown) => void };
		if (typeof app.saveLocalStorage === "function") {
			this.app.saveLocalStorage(`inkwell-${key}`, value);
			return;
		}
		try {
			const k = `inkwell-${this.app.vault.getName()}-${key}`;
			if (value === null) window.localStorage.removeItem(k);
			else window.localStorage.setItem(k, JSON.stringify(value));
		} catch {
			// Storage unavailable: the panel just opens in its default place next time.
		}
	};

	/**
	 * Opens a clip of a PDF page in a pop-out window (desktop only): a real
	 * window that can be moved to another screen. Returns false where pop-out
	 * windows are not available.
	 */
	popOutClip = async (pdf: string, page: number, region: Rect, width: number, height: number): Promise<boolean> => {
		if (!Platform.isDesktopApp) {
			new Notice(t("clipPopOutDesktopOnly"));
			return false;
		}
		const leaf = this.app.workspace.openPopoutLeaf({ size: { width: Math.round(width), height: Math.round(height) } });
		await leaf.setViewState({ type: CLIP_VIEW_TYPE, active: true, state: { pdf, page, region } });
		return true;
	};

	/** Shows point (x, y) of a page (page units) in the PDF's reader tab, opening it if needed. */
	revealPdfPoint = async (path: string, page: number, x: number, y: number): Promise<void> => {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!isPdf(file)) {
			new Notice(t("noteLinkPdfMissing", { path }));
			return;
		}
		const leaf = await showPdf(this.app, file);
		// The reader and Inkwell attach asynchronously: try for a few seconds.
		for (let i = 0; i < 60; i++) {
			this.syncAnnotators();
			const view = leaf.view;
			const annotator = view instanceof FileView ? this.annotators.get(view) : undefined;
			if (annotator?.revealPoint(page, x, y)) return;
			await new Promise((r) => window.setTimeout(r, 100));
		}
	};

	/** Opens the PDF named by an annotation note link and shows the mark. */
	private async openMarkFromLink(params: Record<string, string>): Promise<void> {
		const path = params.pdf ?? "";
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!isPdf(file)) {
			new Notice(t("noteLinkPdfMissing", { path }));
			return;
		}
		const leaf = await showPdf(this.app, file);
		const page = Math.max(1, Math.floor(Number(params.page)) || 1);
		// The reader and Inkwell attach asynchronously: try for a few seconds.
		for (let i = 0; i < 60; i++) {
			this.syncAnnotators();
			const view = leaf.view;
			const annotator = view instanceof FileView ? this.annotators.get(view) : undefined;
			if (annotator?.revealMarkFromLink(page, params.mark ?? "")) return;
			await new Promise((r) => window.setTimeout(r, 100));
		}
	}

	// ----- Settings -----

	async loadSettings(): Promise<void> {
		this.settings = sanitizeSettings(await this.loadData());
		this.applyLanguage();
	}

	/** Where the ink file of the PDF at `pdfPath` belongs: Inkwell's folder, or the PDF's attachment folder. */
	inkPathFor(pdfPath: string): string {
		if (this.settings.pdfLocation === "attachments") {
			// Obsidian's "Default location for new attachments" (not in the typed API).
			const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
			const setting = vault.getConfig?.("attachmentFolderPath");
			const dir = attachmentFolderFor(typeof setting === "string" ? setting : "/", pdfPath);
			return normalizePath(pdfInkPathIn(dir, pdfPath));
		}
		return normalizePath(pdfInkPath(this.settings.folder, pdfPath));
	}

	/**
	 * Moves every PDF ink file to where the settings now say it belongs. A file
	 * already at the target is merged with, never overwritten.
	 */
	relocatePdfInk = async (): Promise<void> => {
		for (const a of this.annotators.values()) await a.flush();
		let moved = 0;
		const failed: string[] = [];
		for (const f of this.app.vault.getFiles()) {
			if (f.extension !== "json") continue;
			const text = await this.app.vault.cachedRead(f);
			if (!text.includes('"inkwell-pdf"')) continue;
			let doc: PdfInkDoc;
			try {
				doc = parsePdfDoc(text);
			} catch {
				continue; // not ours, or unreadable: leave it
			}
			const target = this.inkPathFor(doc.pdf);
			if (target === f.path) continue;
			try {
				if (this.app.vault.getAbstractFileByPath(target) instanceof TFile) {
					await this.pdfStore.save(target, doc);
					await this.app.fileManager.trashFile(f);
				} else {
					await ensureParentFolder(this.app, target);
					await this.app.vault.rename(f, target);
				}
				moved++;
			} catch (e) {
				failed.push(`${f.path}: ${(e as Error).message}`);
			}
		}
		for (const a of this.annotators.values()) a.setInkPath(this.inkPathFor(a.pdfPath));
		new Notice(t("pdfInkMoved", { n: moved }));
		for (const f of failed) new Notice(t("pdfInkMoveFailed", { reason: f }));
	};

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.applyLanguage();
		// Re-create header buttons so their tooltip uses the current language.
		this.removeHeaderButtons();
		this.refreshHeaderButtons();
		for (const v of this.canvases) v.refreshPalette();
		for (const a of this.annotators.values()) a.refreshPalette();
	}

	private applyLanguage(): void {
		setLanguage(resolveLanguage(this.settings.language, appLanguage()));
	}
}
