import { App, FuzzySuggestModal, Menu, moment, normalizePath, Notice, TFile } from "obsidian";
import { attachmentPath, writeBinary } from "../exportFiles";
import { t } from "../i18n";
import { IMAGE_EXTENSIONS, imageExtension, isImagePath } from "../objects";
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

function failed(e: unknown): void {
	new Notice(t("imageInsertFailed", { reason: (e as Error)?.message ?? String(e) }));
}

/** Saves an image where Obsidian puts the attachments of `sourcePath`. */
async function saveImage(app: App, blob: Blob, base: string, ext: string, sourcePath: string): Promise<PickedImage> {
	const path = normalizePath(await attachmentPath(app, base, ext, sourcePath));
	await ensureParentFolder(app, path);
	const saved = await writeBinary(app, path, new Uint8Array(await blob.arrayBuffer()));
	return sized(saved.path);
}

/** Name for an image that has none of its own, like the ones Obsidian gives to pasted images. */
function pastedName(): string {
	return `Pasted image ${moment().format("YYYYMMDDHHmmss")}`;
}

/** The image in a paste event: a copied picture, or an image file copied in a file manager. */
export function pastedImageFile(data: DataTransfer | null): File | null {
	return Array.from(data?.files ?? []).find((f) => imageExtension(f.type) !== null) ?? null;
}

/** Saves an image from a paste event and hands it to `place`. */
export async function placePastedFile(
	app: App,
	file: File,
	sourcePath: string,
	place: (image: PickedImage) => void,
): Promise<void> {
	try {
		// A copied picture always arrives as "image.png"; a copied file brings its own name.
		const own = /^image\.\w+$/i.test(file.name) ? "" : file.name.replace(/\.[^.]*$/, "");
		place(await saveImage(app, file, own || pastedName(), imageExtension(file.type) ?? "png", sourcePath));
	} catch (e) {
		failed(e);
	}
}

/** The image on the system clipboard, or null if there is none. */
async function readClipboardImage(win: Window): Promise<{ blob: Blob; ext: string } | null> {
	for (const item of await win.navigator.clipboard.read()) {
		for (const type of item.types) {
			const ext = imageExtension(type);
			if (ext) return { blob: await item.getType(type), ext };
		}
	}
	return null;
}

/**
 * Shows "from vault / from this device / paste" next to `anchor` and calls `place`
 * with the chosen image. Uploaded and pasted images are saved where Obsidian puts the
 * attachments of `sourcePath` (the note or PDF being annotated).
 */
export function pickImage(app: App, anchor: HTMLElement, sourcePath: string, place: (image: PickedImage) => void): void {
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle(t("imageFromVault"))
			.setIcon("image")
			.onClick(() => {
				new ImageSuggestModal(app, (file) => {
					sized(file.path).then(place, failed);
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
					place(await saveImage(app, file, base, ext, sourcePath));
				} catch (e) {
					failed(e);
				}
			}),
	);
	menu.addItem((item) =>
		item
			.setTitle(t("imagePaste"))
			.setIcon("clipboard-paste")
			.onClick(async () => {
				try {
					const found = await readClipboardImage(anchor.ownerDocument.defaultView ?? window);
					if (!found) {
						new Notice(t("imagePasteEmpty"));
						return;
					}
					place(await saveImage(app, found.blob, pastedName(), found.ext, sourcePath));
				} catch (e) {
					failed(e);
				}
			}),
	);
	const r = anchor.getBoundingClientRect();
	menu.showAtPosition({ x: r.left, y: r.bottom + 4 });
}
