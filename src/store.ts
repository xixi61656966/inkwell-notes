import { App, normalizePath, TFile, TFolder } from "obsidian";
import { createDoc, InkDoc, mergeDocs, parseDoc, serializeDoc } from "./model";

/**
 * Reads and writes canvas files. Every save merges with what is on disk, so a
 * stroke written by another device (and synced in) is never overwritten.
 * A file that cannot be parsed is never overwritten either.
 */
export class InkStore {
	constructor(private readonly app: App) {}

	private getFile(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return f instanceof TFile ? f : null;
	}

	exists(path: string): boolean {
		return this.getFile(path) !== null;
	}

	/** Returns null if the file does not exist; throws InkFormatError if it cannot be read. */
	async load(path: string): Promise<InkDoc | null> {
		const file = this.getFile(path);
		if (!file) return null;
		const text = await this.app.vault.read(file);
		if (text.trim() === "") return null;
		return parseDoc(text);
	}

	async create(path: string, doc: InkDoc): Promise<void> {
		const p = normalizePath(path);
		await this.ensureParentFolder(p);
		await this.app.vault.create(p, serializeDoc(doc));
	}

	/**
	 * Merges `local` into the file and returns the merged document.
	 * Throws InkFormatError (without writing) if the file on disk is unreadable.
	 */
	async save(path: string, local: InkDoc): Promise<InkDoc> {
		const file = this.getFile(path);
		if (!file) {
			await this.create(path, local);
			return local;
		}
		// Validate before writing so a damaged or foreign file is left alone.
		const current = await this.app.vault.read(file);
		if (current.trim() !== "") parseDoc(current);

		let merged = local;
		await this.app.vault.process(file, (data) => {
			let disk: InkDoc;
			if (data.trim() === "") {
				disk = createDoc(local.height);
			} else {
				try {
					disk = parseDoc(data);
				} catch {
					// Changed underneath us into something unreadable: leave it untouched.
					merged = local;
					return data;
				}
			}
			merged = mergeDocs(disk, local);
			return serializeDoc(merged);
		});
		return merged;
	}

	/** Writes a copy of `doc` next to `path` and returns the new file's path. */
	async writeRecovery(path: string, doc: InkDoc): Promise<string> {
		const base = normalizePath(path).replace(/\.json$/i, "");
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const target = `${base}.recovered-${stamp}.json`;
		await this.create(target, doc);
		return target;
	}

	private async ensureParentFolder(path: string): Promise<void> {
		const parts = path.split("/").slice(0, -1);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (existing instanceof TFolder) continue;
			if (existing) throw new Error(`Cannot create folder "${current}": a file with that name exists`);
			await this.app.vault.createFolder(current);
		}
	}
}
