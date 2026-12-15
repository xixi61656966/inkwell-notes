import { Editor, getLanguage as getAppLanguage, MarkdownView, Menu, moment, normalizePath, Notice, Plugin, TFile } from "obsidian";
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
import { CanvasHost, InkCanvasView } from "./InkCanvasView";
import { createDoc } from "./model";
import { InkwellSettings, InkwellSettingTab, sanitizeSettings } from "./settings";
import { InkStore } from "./store";
import { resolveLanguage, setLanguage, t } from "./i18n";
import { AUTO_COLOR } from "./palette";

const ICON = "pencil";

/** Obsidian's language code. getLanguage() exists from Obsidian 1.8.7; older versions set moment's locale. */
function appLanguage(): string {
	try {
		if (typeof getAppLanguage === "function") return getAppLanguage();
	} catch {
		// Fall through to moment.
	}
	return moment.locale() || "en";
}

export default class InkwellPlugin extends Plugin implements CanvasHost {
	settings!: InkwellSettings;
	store!: InkStore;
	penColor = AUTO_COLOR;
	private readonly views = new Map<string, Set<InkCanvasView>>();
	/** Pencil buttons added to note headers, so they can be removed again. */
	private readonly headerButtons = new Map<MarkdownView, HTMLElement>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.store = new InkStore(this.app);

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, el, ctx) => {
			const { file } = parseBlock(source);
			if (!file) {
				el.createDiv({
					cls: "inkwell-message is-error",
					text: t("blockMissingFile"),
				});
				return;
			}
			ctx.addChild(new InkCanvasView(el, this, normalizePath(file)));
		});

		// Left sidebar button: a small menu with both actions.
		this.addRibbonIcon(ICON, "Inkwell", (evt) => this.showRibbonMenu(evt));

		// Pencil button in the header of every open note.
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

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile)) return;
				const views = this.views.get(file.path);
				if (views) for (const v of views) void v.onExternalChange();
			}),
		);

		this.addSettingTab(new InkwellSettingTab(this.app, this));
	}

	// ----- Canvas registry (used by InkCanvasView) -----

	attachView(view: InkCanvasView): void {
		let set = this.views.get(view.path);
		if (!set) {
			set = new Set();
			this.views.set(view.path, set);
		}
		set.add(view);
	}

	detachView(view: InkCanvasView): void {
		const set = this.views.get(view.path);
		if (!set) return;
		set.delete(view);
		if (set.size === 0) this.views.delete(view.path);
	}

	// ----- UI entry points -----

	private showRibbonMenu(evt: MouseEvent): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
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
		menu.showAtMouseEvent(evt);
	}

	/** Adds the header button to notes that lack it; removes all of them if the setting is off. */
	refreshHeaderButtons(): void {
		if (!this.settings.showHeaderButton) {
			this.removeHeaderButtons();
			return;
		}
		const open = new Set<MarkdownView>();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			open.add(view);
			if (this.headerButtons.has(view)) continue;
			const button = view.addAction(ICON, t("insertCanvas"), () => void this.insertIntoView(view));
			button.addClass("inkwell-header-button");
			this.headerButtons.set(view, button);
		}
		// Forget views that were closed.
		for (const view of [...this.headerButtons.keys()]) {
			if (!open.has(view)) this.headerButtons.delete(view);
		}
	}

	private removeHeaderButtons(): void {
		for (const button of this.headerButtons.values()) button.remove();
		this.headerButtons.clear();
	}

	// ----- Actions -----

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
		for (const set of this.views.values()) for (const v of set) v.refreshPalette();
	}

	private applyLanguage(): void {
		setLanguage(resolveLanguage(this.settings.language, appLanguage()));
	}
}
