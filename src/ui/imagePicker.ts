import { App, FuzzySuggestModal, Menu, normalizePath, Notice, TFile } from "obsidian";
import { attachmentPath, writeBinary } from "../exportFiles";
import { t } from "../i18n";
import { IMAGE_EXTENSIONS, isImagePath } from "../objects";
import { ensureParentFolder } from "../store";
import { loadImage } from "./objectRender";

/** An image ready to place: its vault path and natural size in pixels. */
export interface PickedImage {
	src: string;
	width: number;
	height: number;
}

class ImageSuggestModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly done: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder(t("imagePickPlaceholder"));
	}

	getItems(): TFile[] {
		return this.app.vault
			.getFiles()
			.filter((f) => isImagePath(f.path))
			.sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.done(file);
	}
}

/** Asks for one image file from this device (file picker, camera or gallery on tablets). */
function chooseDeviceFile(doc: Document): Promise<File | null> {
	return new Promise((resolve) => {
		const input = doc.createElement("input");
		input.type = "file";
		input.accept = IMAGE_EXTENSIONS.map((e) => `.${e}`).join(",") + ",image/*";
		input.style.display = "none";
		doc.body.appendChild(input);
		input.addEventListener("change", () => {
			resolve(input.files?.[0] ?? null);
			input.remove();
		});
		// No "cancel" event everywhere: an abandoned picker simply never resolves.
		input.addEventListener("cancel", () => {
			resolve(null);
			input.remove();
		});
		input.click();
	});
}

async function sized(src: string): Promise<PickedImage> {
	const img = await loadImage(src);
	if (!img) throw new Error(src);
	return { src, width: img.naturalWidth || 300, height: img.naturalHeight || 200 };
}

/**
 * Shows "from vault / from this device" next to `anchor` and calls `place`
 * with the chosen image. Uploads are saved where Obsidian puts the
 * attachments of `sourcePath` (the note or PDF being annotated).
 */
export function pickImage(app: App, anchor: HTMLElement, sourcePath: string, place: (image: PickedImage) => void): void {
	const fail = (e: unknown) => new Notice(t("imageInsertFailed", { reason: (e as Error)?.message ?? String(e) }));
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle(t("imageFromVault"))
			.setIcon("image")
			.onClick(() => {
				new ImageSuggestModal(app, (file) => {
					sized(file.path).then(place, fail);
				}).open();
			}),
	);
	menu.addItem((item) =>
		item
			.setTitle(t("imageFromDevice"))
			.setIcon("upload")
			.onClick(async () => {
				try {
					const file = await chooseDeviceFile(anchor.ownerDocument);
					if (!file) return;
					const dot = file.name.lastIndexOf(".");
					const ext = (dot > 0 ? file.name.slice(dot + 1) : "png").toLowerCase();
					const base = dot > 0 ? file.name.slice(0, dot) : file.name || "image";
					const path = normalizePath(await attachmentPath(app, base, ext, sourcePath));
					await ensureParentFolder(app, path);
					const saved = await writeBinary(app, path, new Uint8Array(await file.arrayBuffer()));
					place(await sized(saved.path));
				} catch (e) {
					fail(e);
				}
			}),
	);
	const r = anchor.getBoundingClientRect();
	menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
}
