import { App, Notice, normalizePath, TFile } from "obsidian";
import { uniqueName } from "./exportGeometry";
import { t } from "./i18n";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** A free path "<folder>/<base>.<ext>" (or "… 2.ext", …). */
export function freePath(app: App, folder: string, base: string, ext: string): string {
	const clean = base.replace(/[\\/:*?"<>|#^[\]]/g, "_").trim() || "Inkwell";
	const name = uniqueName(clean, ext, (n) => app.vault.getAbstractFileByPath(normalizePath(folder ? `${folder}/${n}` : n)) !== null);
	return normalizePath(folder ? `${folder}/${name}` : name);
}

/** Where Obsidian puts attachments for `sourcePath` (falls back to the note's folder). */
export async function attachmentPath(app: App, base: string, ext: string, sourcePath: string): Promise<string> {
	const fm = app.fileManager as unknown as {
		getAvailablePathForAttachment?: (filename: string, sourcePath?: string) => Promise<string>;
	};
	if (typeof fm.getAvailablePathForAttachment === "function") {
		const clean = base.replace(/[\\/:*?"<>|#^[\]]/g, "_").trim() || "Inkwell";
		return fm.getAvailablePathForAttachment(`${clean}.${ext}`, sourcePath);
	}
	const folder = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
	return freePath(app, folder, base, ext);
}

/** Writes a new binary file into the vault. */
export async function writeBinary(app: App, path: string, bytes: Uint8Array): Promise<TFile> {
	return app.vault.createBinary(path, toArrayBuffer(bytes));
}

/** "Exported: name  Open" notice; "Open" opens the file in a new tab. */
export function exportedNotice(app: App, file: TFile): void {
	const frag = createFragment((f) => {
		f.appendText(t("exportedTo", { name: file.path }) + " ");
		const link = f.createEl("a", { text: t("open"), href: "#" });
		link.addEventListener("click", (e) => {
			e.preventDefault();
			void app.workspace.getLeaf("tab").openFile(file);
		});
	});
	new Notice(frag, 8000);
}

/** A canvas as PNG bytes. */
export async function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))), "image/png");
	});
}
