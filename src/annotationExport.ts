import { App, FileView, moment, normalizePath, TFile, WorkspaceLeaf } from "obsidian";
import { buildAnnotationNote, markUrl, NoteMark, NoteText, splitFrontmatter, wikiTarget } from "./annotationNote";
import { freePath } from "./exportFiles";
import { t } from "./i18n";
import { listMarks, markStyleOf } from "./marks";
import { PdfInkDoc } from "./pdfModel";
import { markStyleLabel } from "./ui/InkToolbar";

/** Frontmatter keys of an annotation note: the PDF it belongs to, and when it was last written. */
export const NOTE_PDF_KEY = "inkwell-pdf";
const NOTE_UPDATED_KEY = "inkwell-updated";

export type AnnotationNoteLocation = "pdf" | "default";

/** The annotation note of `pdf`: a note whose "inkwell-pdf" property links to it. */
export function findAnnotationNote(app: App, pdf: TFile): TFile | null {
	for (const f of app.vault.getMarkdownFiles()) {
		const target = wikiTarget(app.metadataCache.getFileCache(f)?.frontmatter?.[NOTE_PDF_KEY]);
		if (target && app.metadataCache.getFirstLinkpathDest(target, f.path) === pdf) return f;
	}
	return null;
}

/**
 * Writes the PDF's text marks into its annotation note, creating the note
 * the first time. An existing note is updated in place: the user's own text
 * in it is kept (see buildAnnotationNote). Returns the note, or null when
 * there is nothing to write yet.
 */
export async function writeAnnotationNote(
	app: App,
	pdf: TFile,
	doc: PdfInkDoc,
	location: AnnotationNoteLocation,
): Promise<TFile | null> {
	const marks: NoteMark[] = listMarks(doc).map(({ page, mark }) => ({
		page,
		id: mark.id,
		color: mark.color,
		style: markStyleOf(mark),
		text: mark.text,
		note: mark.note,
		sideNote: mark.sideNote,
	}));
	const parent = location === "pdf" ? pdf.parent : app.fileManager.getNewFileParent(pdf.path);
	const folder = parent && parent.path !== "/" ? parent.path : "";
	const base = t("noteName", { name: pdf.basename });
	let existing = findAnnotationNote(app, pdf);
	if (!existing) {
		// Just written and not indexed yet: the usual name, with our content in it.
		const name = `${base.replace(/[\\/:*?"<>|#^[\]]/g, "_").trim()}.md`;
		const usual = app.vault.getAbstractFileByPath(normalizePath(folder ? `${folder}/${name}` : name));
		if (usual instanceof TFile && /^%% inkwell:(page|mark) /m.test(await app.vault.cachedRead(usual))) existing = usual;
	}
	if (!existing && marks.length === 0) return null;

	const path = existing?.path ?? freePath(app, folder, base, "md");
	const notePath = normalizePath(path);
	const vault = app.vault.getName();
	const text: NoteText = {
		title: t("noteTitle", { name: pdf.basename }),
		intro: t("noteIntro"),
		page: (n) => app.fileManager.generateMarkdownLink(pdf, notePath, `#page=${n}`, t("pageN", { page: n })),
		style: (s) => markStyleLabel(s),
		note: t("noteNoteLabel"),
		sideNote: t("noteSideNoteLabel"),
		jump: (page, id) => `[${t("noteJump")}](${markUrl(vault, pdf.path, page, id)})`,
		removedTitle: t("noteRemovedTitle"),
		removed: t("noteRemoved"),
	};

	// The property links the note to its PDF, so it is found again after renames
	// (Obsidian updates links in properties when the PDF moves).
	const pdfLink = `[[${app.metadataCache.fileToLinktext(pdf, notePath, false)}]]`;
	const updated = moment().format("YYYY-MM-DD HH:mm");
	if (!existing) {
		const front = `---\n${NOTE_PDF_KEY}: ${JSON.stringify(pdfLink)}\n${NOTE_UPDATED_KEY}: ${updated}\n---\n`;
		return app.vault.create(notePath, front + buildAnnotationNote(null, marks, text));
	}
	await app.vault.process(existing, (data) => {
		const { frontmatter, body } = splitFrontmatter(data);
		return frontmatter + buildAnnotationNote(body, marks, text);
	});
	const fm = app.fileManager as { processFrontMatter?: App["fileManager"]["processFrontMatter"] };
	if (typeof fm.processFrontMatter === "function") {
		await app.fileManager.processFrontMatter(existing, (front: Record<string, unknown>) => {
			front[NOTE_PDF_KEY] = pdfLink;
			front[NOTE_UPDATED_KEY] = updated;
		});
	}
	return existing;
}

/** Shows `file`: its open tab if there is one, else beside the active tab (or in a new tab). */
export async function showNote(app: App, file: TFile, beside: boolean): Promise<void> {
	const open = app.workspace.getLeavesOfType("markdown").find((l) => l.view instanceof FileView && l.view.file === file);
	if (open) {
		await revealLeaf(app, open);
		return;
	}
	const leaf = beside ? app.workspace.getLeaf("split", "vertical") : app.workspace.getLeaf("tab");
	await leaf.openFile(file);
}

/** The tab showing `pdf`, opened in a new tab if needed, and brought to the front. */
export async function showPdf(app: App, pdf: TFile): Promise<WorkspaceLeaf> {
	let leaf = app.workspace.getLeavesOfType("pdf").find((l) => l.view instanceof FileView && l.view.file === pdf);
	if (leaf) await revealLeaf(app, leaf);
	else {
		leaf = app.workspace.getLeaf("tab");
		await leaf.openFile(pdf, { active: true });
	}
	return leaf;
}

async function revealLeaf(app: App, leaf: WorkspaceLeaf): Promise<void> {
	const ws = app.workspace as { revealLeaf?: (leaf: WorkspaceLeaf) => Promise<void> };
	if (typeof ws.revealLeaf === "function") await app.workspace.revealLeaf(leaf);
	else app.workspace.setActiveLeaf(leaf, { focus: true });
}
