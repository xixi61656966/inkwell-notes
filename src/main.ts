import { Editor, normalizePath, Notice, Plugin, TFile } from "obsidian";
import { blockText, CODE_BLOCK_LANGUAGE, joinVaultPath, newCanvasFileName, parseBlock } from "./codeblock";
import { CanvasHost, InkCanvasView } from "./InkCanvasView";
import { createDoc } from "./model";
import { InkwellSettings, InkwellSettingTab, sanitizeSettings } from "./settings";
import { InkStore } from "./store";

export default class InkwellPlugin extends Plugin implements CanvasHost {
	settings!: InkwellSettings;
	store!: InkStore;
	private readonly views = new Map<string, Set<InkCanvasView>>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.store = new InkStore(this.app);

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, el, ctx) => {
			const { file } = parseBlock(source);
			if (!file) {
				el.createDiv({
					cls: "inkwell-message is-error",
					text: 'Inkwell: this block needs a line like "file: Inkwell/my-canvas.json".',
				});
				return;
			}
			ctx.addChild(new InkCanvasView(el, this, normalizePath(file)));
		});

		this.addCommand({
			id: "insert-canvas",
			name: "Insert handwriting canvas",
			editorCallback: (editor) => this.insertCanvas(editor),
		});

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				menu.addItem((item) =>
					item
						.setTitle("Insert handwriting canvas")
						.setIcon("pencil")
						.onClick(() => this.insertCanvas(editor)),
				);
			}),
		);

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile)) return;
				const views = this.views.get(file.path);
				if (views) for (const v of views) void v.onExternalChange();
			}),
		);

		this.addSettingTab(new InkwellSettingTab(this.app, this));
	}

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

	private async insertCanvas(editor: Editor): Promise<void> {
		try {
			const name = newCanvasFileName(new Date());
			const path = normalizePath(joinVaultPath(this.settings.folder, name));
			await this.store.create(path, createDoc(this.settings.defaultHeight));
			const cursor = editor.getCursor();
			const prefix = cursor.ch > 0 ? "\n" : "";
			editor.replaceSelection(prefix + blockText(path));
		} catch (e) {
			new Notice(`Inkwell: could not create canvas: ${(e as Error).message}`);
		}
	}

	async loadSettings(): Promise<void> {
		this.settings = sanitizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}
