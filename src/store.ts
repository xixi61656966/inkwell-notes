import { App, normalizePath, TFile, TFolder } from "obsidian";
import { createDoc, InkDoc, mergeDocs, parseDoc, serializeDoc } from "./model";
import { createPdfDoc, mergePdfDocs, parsePdfDoc, PdfInkDoc, serializePdfDoc } from "./pdfModel";

/** How one kind of ink file is read, written and merged. */
export interface Codec<T> {
	parse(text: string): T;
	serialize(doc: T): string;
	merge(a: T, b: T): T;
	/** Stand-in for an empty file on disk. */
	empty(local: T): T;
}

export const canvasCodec: Codec<InkDoc> = {
	parse: parseDoc,
	serialize: serializeDoc,
	merge: mergeDocs,
	empty: (local) => createDoc(local.height),
};

export const pdfCodec: Codec<PdfInkDoc> = {
	parse: parsePdfDoc,
	serialize: serializePdfDoc,
	merge: mergePdfDocs,
	empty: (local) => createPdfDoc(local.pdf),
};

/**
 * Reads and writes ink files. Every save merges with what is on disk, so a
 * stroke written by another device (and synced in) is never overwritten.
 * A file that cannot be parsed is never overwritten either.
 */
export class InkStore<T> {
	constructor(
		private readonly app: App,
		private readonly codec: Codec<T>,
	) {}

	private getFile(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return f instanceof TFile ? f : null;
	}

	exists(path: string): boolean {
		return this.getFile(path) !== null;
	}

	/** Returns null if the file does not exist or is empty; throws InkFormatError if it cannot be read. */
	async load(path: string): Promise<T | null> {
		const file = this.getFile(path);
		if (!file) return null;
		const text = await this.app.vault.read(file);
		if (text.trim() === "") return null;
		return this.codec.parse(text);
	}

	async create(path: string, doc: T): Promise<void> {
		const p = normalizePath(path);
		await ensureParentFolder(this.app, p);
		await this.app.vault.create(p, this.codec.serialize(doc));
	}

	/**
	 * Merges `local` into the file and returns the merged document.
	 * Throws InkFormatError (without writing) if the file on disk is unreadable.
	 */
	async save(path: string, local: T): Promise<T> {
		const file = this.getFile(path);
		if (!file) {
			await this.create(path, local);
			return local;
		}
		// Validate before writing so a damaged or foreign file is left alone.
		const current = await this.app.vault.read(file);
		if (current.trim() !== "") this.codec.parse(current);

		let merged = local;
		await this.app.vault.process(file, (data) => {
			let disk: T;
			if (data.trim() === "") {
				disk = this.codec.empty(local);
			} else {
				try {
					disk = this.codec.parse(data);
				} catch {
					// Changed underneath us into something unreadable: leave it untouched.
					merged = local;
					return data;
				}
			}
			merged = this.codec.merge(disk, local);
			return this.codec.serialize(merged);
		});
		return merged;
	}

	/** Writes a copy of `doc` next to `path` and returns the new file's path. */
	async writeRecovery(path: string, doc: T): Promise<string> {
		const base = normalizePath(path).replace(/\.json$/i, "");
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const target = `${base}.recovered-${stamp}.json`;
		await this.create(target, doc);
		return target;
	}
}

export async function ensureParentFolder(app: App, path: string): Promise<void> {
	const parts = path.split("/").slice(0, -1);
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (existing instanceof TFolder) continue;
		if (existing) throw new Error(`Cannot create folder "${current}": a file with that name exists`);
		await app.vault.createFolder(current);
	}
}
