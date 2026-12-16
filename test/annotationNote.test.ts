import { describe, expect, it } from "vitest";
import {
	buildAnnotationNote,
	escapeNoteText,
	markUrl,
	NoteMark,
	NoteText,
	splitFrontmatter,
	wikiTarget,
} from "../src/annotationNote";

const text: NoteText = {
	title: "Paper annotations",
	intro: "Write below any annotation; updates keep it.",
	page: (n) => `[[Paper.pdf#page=${n}|Page ${n}]]`,
	style: (s) => s,
	note: "Note:",
	sideNote: "Side note:",
	jump: (page, id) => `[Open](obsidian://inkwell?page=${page}&mark=${id})`,
	removedTitle: "Deleted annotations",
	removed: "Deleted from the PDF",
};

function mark(id: string, page: number, extra: Partial<NoteMark> = {}): NoteMark {
	return { id, page, color: "#FFB300", style: "highlight", text: `quote ${id}`, ...extra };
}

describe("annotation note", () => {
	it("writes a new note grouped by page, with colors, notes and jump links", () => {
		const out = buildAnnotationNote(
			null,
			[mark("a", 1, { note: "first\nsecond" }), mark("b", 1, { sideNote: "aside", color: "auto" }), mark("c", 3)],
			text,
		);
		expect(out).toBe(
			[
				"# Paper annotations",
				"",
				"%% Write below any annotation; updates keep it. %%",
				"",
				"%% inkwell:page 1 %%",
				"## [[Paper.pdf#page=1|Page 1]]",
				"",
				"%% inkwell:mark a %%",
				"> [!inkwell|ffb300] highlight · [Open](obsidian://inkwell?page=1&mark=a)",
				"> quote a",
				">",
				"> **Note:** first",
				"> second",
				"",
				"%% inkwell:mark b %%",
				"> [!inkwell] highlight · [Open](obsidian://inkwell?page=1&mark=b)",
				"> quote b",
				">",
				"> **Side note:** aside",
				"",
				"%% inkwell:page 3 %%",
				"## [[Paper.pdf#page=3|Page 3]]",
				"",
				"%% inkwell:mark c %%",
				"> [!inkwell|ffb300] highlight · [Open](obsidian://inkwell?page=3&mark=c)",
				"> quote c",
				"",
			].join("\n"),
		);
	});

	it("is stable: updating with the same marks changes nothing", () => {
		const marks = [mark("a", 1, { note: "n" }), mark("b", 2)];
		const once = buildAnnotationNote(null, marks, text);
		expect(buildAnnotationNote(once, marks, text)).toBe(once);
	});

	it("keeps the user's text under its mark, page and preamble when marks change", () => {
		const first = buildAnnotationNote(null, [mark("a", 1), mark("b", 2)], text);
		const edited = first
			.replace("# Paper annotations", "# My reading notes\n\nIntro I wrote.")
			.replace("> quote a\n", "> quote a\n\nMy thoughts on a.\n- point\n")
			.replace("## [[Paper.pdf#page=2|Page 2]]\n", "## [[Paper.pdf#page=2|Page 2]]\n\nAbout page 2.\n");
		// "a" changed its note, and a new mark "z" came before "b" on page 2.
		const out = buildAnnotationNote(edited, [mark("a", 1, { note: "new note" }), mark("z", 2), mark("b", 2)], text);
		expect(out).toContain("# My reading notes\n\nIntro I wrote.\n");
		expect(out).toContain("> **Note:** new note\n\nMy thoughts on a.\n- point\n");
		expect(out).toContain("## [[Paper.pdf#page=2|Page 2]]\n\nAbout page 2.\n\n%% inkwell:mark z %%");
		expect(out.indexOf("inkwell:mark z")).toBeLessThan(out.indexOf("inkwell:mark b"));
	});

	it("moves the text of deleted marks to a last section, and drops deleted marks with none", () => {
		const first = buildAnnotationNote(null, [mark("a", 1), mark("b", 1), mark("c", 2)], text);
		const edited = first.replace("> quote a\n", "> quote a\n\nKeep me.\n");
		const out = buildAnnotationNote(edited, [mark("c", 2)], text);
		expect(out).not.toContain("inkwell:mark a");
		expect(out).not.toContain("quote b");
		expect(out).not.toContain("inkwell:page 1 %%");
		expect(out).toContain(
			[
				"%% inkwell:page removed %%",
				"## Deleted annotations",
				"",
				"%% inkwell:removed a %%",
				"> [!inkwell-removed] Deleted from the PDF",
				"> quote a",
				"",
				"Keep me.",
			].join("\n"),
		);
		// Updating again keeps it as it is.
		expect(buildAnnotationNote(out, [mark("c", 2)], text)).toBe(out);
		// The mark comes back (undo or sync): it takes its text back.
		const back = buildAnnotationNote(out, [mark("a", 1), mark("c", 2)], text);
		expect(back).toContain("> quote a\n\nKeep me.\n");
		expect(back).not.toContain("inkwell:removed");
	});

	it("keeps a page heading the user wrote under after its marks are gone", () => {
		const first = buildAnnotationNote(null, [mark("a", 4)], text);
		const edited = first.replace("|Page 4]]\n", "|Page 4]]\n\nSummary of page 4.\n");
		const out = buildAnnotationNote(edited, [], text);
		expect(out).toContain("## [[Paper.pdf#page=4|Page 4]]\n\nSummary of page 4.\n");
		expect(out).not.toContain("inkwell:mark a");
	});

	it("puts an existing note without Inkwell content above the annotations", () => {
		const out = buildAnnotationNote("Some notes already here.\n", [mark("a", 1)], text);
		expect(out.startsWith("Some notes already here.\n\n%% inkwell:page 1 %%")).toBe(true);
	});

	it("leaves out quotes and notes that are empty", () => {
		const out = buildAnnotationNote(null, [mark("a", 1, { text: "  ", note: "" })], text);
		expect(out).toContain("> [!inkwell|ffb300] highlight · [Open](obsidian://inkwell?page=1&mark=a)\n");
		expect(out).not.toContain("**Note:**");
	});

	it("keeps quoted text from becoming tags, comments or headings", () => {
		expect(escapeNoteText("C# and #tag and %%x%%")).toBe("C# and \\#tag and %\\%x%\\%");
		expect(escapeNoteText("# Heading")).toBe("\\# Heading");
		expect(escapeNoteText("plain text")).toBe("plain text");
		const out = buildAnnotationNote(null, [mark("a", 1, { text: "see #1a and %%" })], text);
		expect(out).toContain("> see \\#1a and %\\%");
	});
});

describe("note helpers", () => {
	it("splits frontmatter from the body", () => {
		expect(splitFrontmatter("---\na: 1\n---\nbody\n")).toEqual({ frontmatter: "---\na: 1\n---\n", body: "body\n" });
		expect(splitFrontmatter("no frontmatter")).toEqual({ frontmatter: "", body: "no frontmatter" });
	});

	it("reads the PDF link in the frontmatter", () => {
		expect(wikiTarget("[[Papers/Paper.pdf]]")).toBe("Papers/Paper.pdf");
		expect(wikiTarget("[[Paper.pdf|Paper]]")).toBe("Paper.pdf");
		expect(wikiTarget("Paper.pdf")).toBeNull();
		expect(wikiTarget(3)).toBeNull();
	});

	it("builds a jump URL safe inside a Markdown link", () => {
		const url = markUrl("My Vault", "Papers/A (draft).pdf", 3, "ab1");
		expect(url).toBe("obsidian://inkwell?vault=My%20Vault&pdf=Papers%2FA%20%28draft%29.pdf&page=3&mark=ab1");
		expect(url).not.toMatch(/[ ()]/);
	});
});
