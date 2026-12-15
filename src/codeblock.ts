/**
 * The Markdown side of a canvas: a fenced code block that points at a JSON file.
 *
 * ```inkwell
 * file: Inkwell/ink-20261214-101500-ab12.json
 * ```
 */

export const CODE_BLOCK_LANGUAGE = "inkwell";

export interface BlockConfig {
	file: string | null;
}

export function parseBlock(source: string): BlockConfig {
	for (const line of source.split(/\r?\n/)) {
		const m = /^\s*file\s*:\s*(.+?)\s*$/.exec(line);
		if (m) {
			let file = m[1];
			if (file.length >= 2 && (file[0] === '"' || file[0] === "'") && file[file.length - 1] === file[0]) {
				file = file.slice(1, -1);
			}
			return { file: file.length > 0 ? file : null };
		}
	}
	return { file: null };
}

export function blockText(filePath: string): string {
	return "```" + CODE_BLOCK_LANGUAGE + "\nfile: " + filePath + "\n```\n";
}

function pad(n: number, width = 2): string {
	return String(n).padStart(width, "0");
}

/** A file name that sorts by creation time and is unlikely to collide across devices. */
export function newCanvasFileName(date: Date, random: () => number = Math.random): string {
	const stamp =
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
		`-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
	const suffix = Math.floor(random() * 1679616)
		.toString(36)
		.padStart(4, "0");
	return `ink-${stamp}-${suffix}.json`;
}

/** Appends a canvas block to the end of a note, separated by a blank line. */
export function appendBlock(content: string, block: string): string {
	if (content.trim() === "") return block;
	const trimmed = content.replace(/\s+$/, "");
	return `${trimmed}\n\n${block}`;
}

/** Name for a new handwriting note, e.g. "Handwriting 2026-12-14 22.15.md". */
export function newNoteBaseName(date: Date, prefix = "Handwriting"): string {
	return (
		`${prefix} ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
		`${pad(date.getHours())}.${pad(date.getMinutes())}`
	);
}

/** First path "<folder>/<base>.md", "<folder>/<base> 2.md", ... for which `exists` is false. */
export function uniqueNotePath(folder: string, base: string, exists: (path: string) => boolean): string {
	for (let n = 1; ; n++) {
		const path = joinVaultPath(folder, n === 1 ? `${base}.md` : `${base} ${n}.md`);
		if (!exists(path)) return path;
	}
}

/** Joins a folder and a file name into a vault path (no leading or doubled slashes). */
export function joinVaultPath(folder: string, name: string): string {
	const clean = folder
		.replace(/\\/g, "/")
		.split("/")
		.filter((part) => part.length > 0 && part !== ".")
		.join("/");
	return clean ? `${clean}/${name}` : name;
}
