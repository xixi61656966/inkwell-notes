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
import { createDoc, InkDoc } from "./model";
import { PDF_VIEW_TYPE, PdfInkView } from "./PdfInkView";
import { parsePdfDoc, pdfInkPath, PdfInkDoc, serializePdfDoc } from "./pdfModel";
import { InkwellSettings, InkwellSettingTab, sanitizeSettings } from "./settings";
import { canvasCodec, ensureParentFolder, InkStore, pdfCodec } from "./store";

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
	/** Buttons added to note and PDF headers, so they can be removed again. */
	private readonly headerButtons = new Map<ItemView, HTMLElement>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.store = new InkStore(this.app, canvasCodec);
		this.pdfStore = new InkStore(this.app, pdfCodec);

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, el, ctx) => {
			const { file } = parseBlock(source);
			if (!file) {
				el.createDiv({ cls: "inkwell-message is-error", text: t("blockMissingFile") });
				return;
			}
			ctx.addChild(new InkCanvasView(el, this, normalizePath(file)));
		});

		this.registerView(PDF_VIEW_TYPE, (leaf) => new PdfInkView(leaf, this));

		// Left sidebar button: a small menu with every action.
		this.addRibbonIcon(ICON, "Inkwell", (evt) => this.showRibbonMenu(evt));

		// Buttons in the header of open notes and PDFs.
		this.app.workspace.onLayoutReady(() => this.refreshHeaderButtons());
		this.registerEvent(this.app.workspace.on("layout-change", () => this.refreshHeaderButtons()));
		this.register(() => this.removeHeaderButtons());

		// Right-click / long-press menu in the editor.
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				menu.addItem((item) =>
					item
						.setTitle(t("insertCanvas"))
						.setIcon(ICON)
						.onClick(() => this.insertAtCursor(editor)),
				);
			}),
		);

		// Right-click / long-press menu on a PDF in the file explorer or a tab.
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!isPdf(file)) return;
				menu.addItem((item) =>
					item
						.setTitle(t("annotatePdf"))
						.setIcon(ICON)
						.onClick(() => this.openPdf(file)),
				);
			}),
		);

		// Commands stay available for people who prefer the command palette or hotkeys.
		this.addCommand({
			id: "insert-canvas",
			name: t("insertCanvas"),
			editorCallback: (editor) => this.insertAtCursor(editor),
		});
		this.addCommand({
			id: "new-handwriting-note",
			name: t("newNote"),
			callback: () => this.createHandwritingNote(),
		});
		this.addCommand({
			id: "annotate-pdf",
			name: t("annotatePdf"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!isPdf(file)) return false;
				if (!checking) void this.openPdf(file);
				return true;
			},
		});

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile)) return;
				const views = this.views.get(file.path);
				if (views) for (const v of views) void v.onExternalChange();
			}),
		);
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

	private pdfViews(): PdfInkView[] {
		return this.app.workspace
			.getLeavesOfType(PDF_VIEW_TYPE)
			.map((leaf) => leaf.view)
			.filter((v): v is PdfInkView => v instanceof PdfInkView);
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
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(isPdf(active) ? t("ribbonAnnotatePdf", { name: active.basename }) : t("ribbonNoPdf"))
				.setIcon("file-text")
				.setDisabled(!isPdf(active))
				.onClick(() => {
					if (isPdf(active)) void this.openPdf(active);
				}),
		);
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
			const button = view.addAction(ICON, t("annotatePdf"), () => {
				if (isPdf(view.file)) void this.openPdf(view.file, leaf);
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

	/** Opens a PDF in Inkwell's PDF view (in `leaf`, or the current tab). */
	async openPdf(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
		const target = leaf ?? this.app.workspace.getLeaf(false);
		await target.setViewState({ type: PDF_VIEW_TYPE, state: { file: file.path }, active: true });
		this.app.workspace.revealLeaf(target);
	}

	/** Moves the ink file along with a renamed or moved PDF. Ink is never deleted. */
	private async onPdfRenamed(file: TFile, oldPath: string): Promise<void> {
		const from = pdfInkPath(this.settings.folder, oldPath);
		const to = pdfInkPath(this.settings.folder, file.path);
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
		for (const view of this.pdfViews()) {
			if (view.path === from) await view.handlePdfRenamed(file);
		}
	}

	/** Creates a new canvas file and returns its vault path, or null after telling the user why not. */
	private async createCanvasFile(): Promise<string | null> {
		try {
			const name = newCanvasFileName(new Date());
			const path = normalizePath(joinVaultPath(this.settings.folder, name));
			await this.store.create(path, createDoc(this.settings.defaultHeight));
			return path;
		} catch (e) {
			new Notice(t("createCanvasFailed", { reason: (e as Error).message }));
			return null;
		}
	}

	private async insertAtCursor(editor: Editor): Promise<void> {
		const path = await this.createCanvasFile();
		if (!path) return;
		const prefix = editor.getCursor().ch > 0 ? "\n" : "";
		editor.replaceSelection(prefix + blockText(path));
	}

	/** Inserts at the cursor when editing, or at the end of the note in reading view. */
	private async insertIntoView(view: MarkdownView): Promise<void> {
		const file = view.file;
		if (!file) return;
		if (view.getMode() === "source") {
			await this.insertAtCursor(view.editor);
			return;
		}
		const path = await this.createCanvasFile();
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
			const canvasPath = await this.createCanvasFile();
			if (!canvasPath) return;
			const note = await this.app.vault.create(notePath, blockText(canvasPath));
			await this.app.workspace.getLeaf("tab").openFile(note);
		} catch (e) {
			new Notice(t("createNoteFailed", { reason: (e as Error).message }));
		}
	}

	// ----- Settings -----

	async loadSettings(): Promise<void> {
		this.settings = sanitizeSettings(await this.loadData());
		this.applyLanguage();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.applyLanguage();
		// Re-create header buttons so their tooltip uses the current language.
		this.removeHeaderButtons();
		this.refreshHeaderButtons();
		for (const v of this.canvases) v.refreshPalette();
		for (const v of this.pdfViews()) v.refreshPalette();
	}

	private applyLanguage(): void {
		setLanguage(resolveLanguage(this.settings.language, appLanguage()));
	}
}
