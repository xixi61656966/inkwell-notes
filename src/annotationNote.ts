/**
 * A PDF's text marks written out as a Markdown note, and updated again later
 * without losing what the user wrote in it. Pure module, unit tested.
 *
 * The note body is a preamble (title, anything the user put above the first
 * annotation), then one section per page: a heading, then one callout per
 * mark. Each generated piece starts with a hidden marker comment line:
 *
 *   %% inkwell:page 3 %%           followed by the page heading
 *   %% inkwell:mark <id> %%        followed by the mark's callout ("> " lines)
 *   %% inkwell:removed <id> %%     a mark deleted from the PDF, kept for the text under it
 *
 * Whatever the user writes below a callout (or below a page heading) belongs
 * to that mark (or page) and travels with it when the note is updated. A
 * mark deleted from the PDF keeps the user's text, moved to a last section.
 */

import { MarkStyle } from "./model";

export interface NoteMark {
	page: number;
	id: string;
	color: string;
	style: MarkStyle;
	text?: string;
	note?: string;
	sideNote?: string;
}

export interface NoteText {
	/** Heading of a new note. */
	title: string;
	/** Hidden hint under the title of a new note. */
	intro: string;
	/** Page heading, usually a link to that page of the PDF. */
	page(n: number): string;
	style(style: MarkStyle): string;
	/** Labels in front of the notes, with their punctuation ("Note:"). */
	note: string;
	sideNote: string;
	/** Markdown link that opens the PDF at this mark, or "" for none. */
	jump(page: number, id: string): string;
	/** Heading of the section with deleted marks. */
	removedTitle: string;
	/** Callout title of a deleted mark. */
	removed: string;
}

const MARKER = /^%% inkwell:(page|mark|removed) (\S+) %%\s*$/;
const REMOVED_KEY = "removed";

type Kind = "page" | "mark" | "removed";

interface Item {
	kind: Kind;
	key: string;
	/** Generated lines, marker first. */
	head: string[];
	/** The user's lines below the generated part. */
	tail: string[];
}

interface Parsed {
	/** null when the note has no Inkwell content yet. */
	preamble: string[] | null;
	items: Item[];
}

function parse(body: string): Parsed {
	const lines = body.replace(/\r\n?/g, "\n").split("\n");
	const first = lines.findIndex((l) => MARKER.test(l));
	if (first < 0) return { preamble: null, items: [] };
	const items: Item[] = [];
	let i = first;
	while (i < lines.length) {
		const m = MARKER.exec(lines[i]);
		if (!m) {
			i++;
			continue; // unreachable: every item consumes up to the next marker
		}
		const kind = m[1] as Kind;
		const head = [lines[i++]];
		if (kind === "page") {
			if (i < lines.length && /^#{1,6} /.test(lines[i])) head.push(lines[i++]);
		} else {
			while (i < lines.length && lines[i].startsWith(">")) head.push(lines[i++]);
		}
		const tail: string[] = [];
		while (i < lines.length && !MARKER.test(lines[i])) tail.push(lines[i++]);
		items.push({ kind, key: m[2], head, tail: trimBlank(tail) });
	}
	return { preamble: trimBlank(lines.slice(0, first)), items };
}

function trimBlank(lines: string[]): string[] {
	let a = 0;
	let b = lines.length;
	while (a < b && !lines[a].trim()) a++;
	while (b > a && !lines[b - 1].trim()) b--;
	return lines.slice(a, b);
}

/**
 * Keeps quoted PDF text and notes from turning into tags, hidden comments or
 * headings when shown in a note.
 */
export function escapeNoteText(line: string): string {
	return line
		.replace(/%%/g, "%\\%")
		.replace(/(^|\s)#(?=[^\s#])/g, "$1\\#")
		.replace(/^(\s*)(#{1,6}\s)/, "$1\\$2");
}

function quoteLines(text: string): string[] {
	return text
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((l) => (l.trim() ? `> ${escapeNoteText(l)}` : ">"));
}

/** "ffb300" from "#FFB300", for the callout's metadata; "" for anything else. */
function colorMeta(color: string): string {
	return /^#[0-9a-fA-F]{6}$/.test(color) ? color.slice(1).toLowerCase() : "";
}

function markHead(m: NoteMark, text: NoteText): string[] {
	const meta = colorMeta(m.color);
	const jump = text.jump(m.page, m.id);
	const title = [text.style(m.style), jump].filter(Boolean).join(" · ");
	const out = [`%% inkwell:mark ${m.id} %%`, `> [!inkwell${meta ? `|${meta}` : ""}] ${title}`];
	const parts: string[][] = [];
	if (m.text?.trim()) parts.push(quoteLines(m.text.trim()));
	for (const [label, value] of [
		[text.note, m.note],
		[text.sideNote, m.sideNote],
	] as const) {
		if (!value?.trim()) continue;
		const body = quoteLines(value.trim());
		body[0] = `> **${label}** ${body[0].replace(/^> ?/, "")}`;
		parts.push(body);
	}
	parts.forEach((p, i) => {
		if (i > 0) out.push(">");
		out.push(...p);
	});
	return out;
}

/** The generated lines of a mark that was deleted from the PDF: its old content under a "deleted" title. */
function removedHead(item: Item, text: NoteText): string[] {
	if (item.kind === "removed") return item.head;
	const body = item.head.slice(2); // drop the marker and the old title
	return [`%% inkwell:removed ${item.key} %%`, `> [!inkwell-removed] ${text.removed}`, ...body];
}

/**
 * The note body (everything after the frontmatter) for `marks`, merged with
 * `existing` (the current body, or null for a new note). The user's own text
 * is never dropped: it stays in the preamble, under its mark, or (for marks
 * no longer in the PDF) in the last section.
 */
export function buildAnnotationNote(existing: string | null, marks: readonly NoteMark[], text: NoteText): string {
	const old = existing === null ? { preamble: null, items: [] } : parse(existing);
	let preamble = old.preamble;
	if (preamble === null) {
		// A note without our content yet: keep all of it above.
		const kept = existing === null ? [] : trimBlank(existing.replace(/\r\n?/g, "\n").split("\n"));
		preamble = kept.length ? kept : [`# ${text.title}`, "", `%% ${text.intro} %%`];
	}

	const markTails = new Map<string, string[]>();
	const pageTails = new Map<string, string[]>();
	for (const item of old.items) {
		if (item.kind === "page") pageTails.set(item.key, item.tail);
		else if (item.kind === "mark") markTails.set(item.key, item.tail);
	}
	// A deleted mark that came back (undo, sync) takes its text back.
	for (const item of old.items) {
		if (item.kind === "removed" && !markTails.has(item.key)) markTails.set(item.key, item.tail);
	}

	const out: string[] = [...preamble];
	const block = (lines: string[], tail: string[] | undefined) => {
		out.push("", ...lines);
		if (tail?.length) out.push("", ...tail);
	};

	// Pages in order: those with marks, and those where only the user's text is left.
	const pages = new Set<number>(marks.map((m) => m.page));
	for (const [key, tail] of pageTails) {
		const n = Number(key);
		if (Number.isInteger(n) && tail.length) pages.add(n);
	}
	for (const page of [...pages].sort((a, b) => a - b)) {
		block([`%% inkwell:page ${page} %%`, `## ${text.page(page)}`], pageTails.get(String(page)));
		for (const m of marks) if (m.page === page) block(markHead(m, text), markTails.get(m.id));
	}

	// Marks gone from the PDF, kept only where the user wrote something under them.
	const present = new Set(marks.map((m) => m.id));
	const gone = old.items.filter(
		(it) => (it.kind === "mark" || it.kind === "removed") && !present.has(it.key) && it.tail.length,
	);
	const removedTail = pageTails.get(REMOVED_KEY);
	if (gone.length || removedTail?.length) {
		block([`%% inkwell:page ${REMOVED_KEY} %%`, `## ${text.removedTitle}`], removedTail);
		for (const it of gone) block(removedHead(it, text), it.tail);
	}
	return `${out.join("\n")}\n`;
}

/** Splits a note into its frontmatter block (with the closing "---" line) and the body. */
export function splitFrontmatter(data: string): { frontmatter: string; body: string } {
	const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(data);
	if (!m) return { frontmatter: "", body: data };
	return { frontmatter: m[0], body: data.slice(m[0].length) };
}

/** The link target inside a frontmatter value like "[[Folder/Paper.pdf|Paper]]", or null. */
export function wikiTarget(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const m = /^\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]\s*$/.exec(value);
	return m ? m[1].trim() : null;
}

/** An obsidian:// URL that asks Inkwell to open the PDF at a mark. */
export function markUrl(vault: string, pdf: string, page: number, id: string): string {
	const q = (s: string) => encodeURIComponent(s).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return `obsidian://inkwell?vault=${q(vault)}&pdf=${q(pdf)}&page=${page}&mark=${q(id)}`;
}
