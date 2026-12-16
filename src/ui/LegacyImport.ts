import { App, Modal, Notice, Setting, TFile } from "obsidian";
import { t } from "../i18n";
import { convertLegacyFiles, isConflictCopy, LegacyFile, parseLegacyFile } from "../legacyImport";
import { createPdfDoc, PdfInkDoc, withPageInk } from "../pdfModel";
import { openPdfDocument } from "../pdfjs";
import type { InkStore } from "../store";

/** Old annotation files found in the vault, grouped by the PDF they belong to. */
interface Scan {
	groups: { pdf: TFile; files: LegacyFile[]; strokes: number; marks: number }[];
	/** Files whose PDF no longer exists anywhere it used to be. */
	missing: string[];
	conflicts: number;
}

/** Finds the earlier plugin's PDF annotation files. Reads only. */
async function scanVault(app: App): Promise<Scan> {
	const byPdf = new Map<string, Scan["groups"][number]>();
	const missing: string[] = [];
	let conflicts = 0;
	// For PDFs moved since: the vault's PDFs by file name (used when the name is unique).
	const byName = new Map<string, TFile | null>();
	for (const f of app.vault.getFiles()) {
		if (f.extension.toLowerCase() !== "pdf") continue;
		byName.set(f.name, byName.has(f.name) ? null : f);
	}
	for (const f of app.vault.getFiles()) {
		if (f.extension !== "json" || f.stat.size > 20_000_000) continue;
		const isConflict = isConflictCopy(f.path);
		// Cheap check first: the old files all carry this marker near the top.
		const text = await app.vault.cachedRead(f);
		if (!text.includes('"surface"')) continue;
		const legacy = parseLegacyFile(text);
		if (!legacy) continue;
		if (isConflict) {
			conflicts++;
			continue;
		}
		const pdf =
			legacy.pdfPaths
				.map((p) => app.vault.getAbstractFileByPath(p))
				.find((x): x is TFile => x instanceof TFile && x.extension.toLowerCase() === "pdf") ??
			legacy.pdfPaths.map((p) => byName.get(p.split("/").pop() ?? "")).find((x): x is TFile => x instanceof TFile);
		if (!pdf) {
			if (legacy.strokes.length || legacy.marks.length) missing.push(legacy.pdfPaths[0]);
			continue;
		}
		let g = byPdf.get(pdf.path);
		if (!g) {
			g = { pdf, files: [], strokes: 0, marks: 0 };
			byPdf.set(pdf.path, g);
		}
		g.files.push(legacy);
		g.strokes += legacy.strokes.length;
		g.marks += legacy.marks.length;
	}
	const groups = [...byPdf.values()].filter((g) => g.strokes + g.marks > 0).sort((a, b) => a.pdf.path.localeCompare(b.pdf.path));
	return { groups, missing, conflicts };
}

interface Result {
	pdfs: number;
	strokes: number;
	marks: number;
	skipped: number;
	failed: string[];
}

/** Converts every group and merges it into Inkwell's ink file for that PDF. */
async function runImport(
	app: App,
	inkPathFor: (pdfPath: string) => string,
	store: InkStore<PdfInkDoc>,
	scan: Scan,
	progress: (s: string) => void,
): Promise<Result> {
	const r: Result = { pdfs: 0, strokes: 0, marks: 0, skipped: 0, failed: [] };
	for (const [i, g] of scan.groups.entries()) {
		progress(t("legacyProgress", { n: i + 1, total: scan.groups.length, name: g.pdf.basename }));
		try {
			// Marks are stored as fractions of the page: their pages' sizes are needed.
			const sizes = new Map<number, { width: number; height: number }>();
			const markPages = new Set(g.files.flatMap((f) => f.marks.map((m) => m.page)));
			if (markPages.size) {
				const pdf = await openPdfDocument(app, g.pdf);
				try {
					for (const n of markPages) {
						if (!Number.isInteger(n) || n < 1 || n > pdf.numPages) continue;
						const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
						sizes.set(n, { width: vp.width, height: vp.height });
					}
				} finally {
					void pdf.destroy();
				}
			}
			const c = convertLegacyFiles(g.files, (n) => sizes.get(n) ?? null);
			let doc = createPdfDoc(g.pdf.path);
			for (const [page, strokes] of c.pages) doc = withPageInk(doc, page, { strokes, deleted: [] });
			// Merged with what Inkwell already has for this PDF; re-importing adds nothing twice.
			await store.save(inkPathFor(g.pdf.path), doc);
			r.pdfs++;
			r.strokes += c.strokes;
			r.marks += c.marks;
			r.skipped += c.skipped;
		} catch (e) {
			r.failed.push(`${g.pdf.path}: ${(e as Error).message}`);
		}
	}
	return r;
}

/**
 * "Import from Unified Handwriting": scans the vault, shows what was found,
 * and imports on confirmation. The old files are never changed.
 */
export class LegacyImportModal extends Modal {
	private scan: Scan | null = null;
	private busy = false;

	constructor(
		app: App,
		private readonly inkPathFor: (pdfPath: string) => string,
		private readonly store: InkStore<PdfInkDoc>,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(t("legacyTitle"));
		this.contentEl.addClass("inkwell-legacy-import");
		this.contentEl.createEl("p", { text: t("legacyScanning"), cls: "inkwell-legacy-status" });
		void scanVault(this.app).then(
			(scan) => this.showScan(scan),
			(e) => this.showMessage(t("legacyFailed", { reason: (e as Error).message })),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private showMessage(text: string): void {
		this.contentEl.empty();
		this.contentEl.createEl("p", { text });
	}

	private showScan(scan: Scan): void {
		this.scan = scan;
		const el = this.contentEl;
		el.empty();
		if (!scan.groups.length) {
			el.createEl("p", { text: t("legacyNothing") });
			return;
		}
		const strokes = scan.groups.reduce((a, g) => a + g.strokes, 0);
		const marks = scan.groups.reduce((a, g) => a + g.marks, 0);
		el.createEl("p", { text: t("legacyFound", { pdfs: scan.groups.length, strokes, marks }) });
		el.createEl("p", { text: t("legacyExplain"), cls: "inkwell-legacy-note" });
		const list = el.createDiv({ cls: "inkwell-legacy-list" });
		for (const g of scan.groups) {
			const row = list.createDiv({ cls: "inkwell-legacy-row" });
			row.createSpan({ text: g.pdf.path, cls: "inkwell-legacy-path" });
			row.createSpan({ text: t("legacyCounts", { strokes: g.strokes, marks: g.marks }), cls: "inkwell-legacy-counts" });
		}
		if (scan.conflicts) el.createEl("p", { text: t("legacyConflicts", { n: scan.conflicts }), cls: "inkwell-legacy-note" });
		if (scan.missing.length) {
			el.createEl("p", { text: t("legacyMissing", { n: scan.missing.length }), cls: "inkwell-legacy-note" });
			const miss = el.createEl("ul", { cls: "inkwell-legacy-missing" });
			for (const m of scan.missing) miss.createEl("li", { text: m });
		}
		new Setting(el)
			.addButton((b) => b.setButtonText(t("cancel")).onClick(() => this.close()))
			.addButton((b) =>
				b
					.setCta()
					.setButtonText(t("legacyImport"))
					.onClick(() => void this.doImport()),
			);
	}

	private async doImport(): Promise<void> {
		const scan = this.scan;
		if (!scan || this.busy) return;
		this.busy = true;
		const el = this.contentEl;
		el.empty();
		const status = el.createEl("p", { text: t("legacyScanning") });
		const r = await runImport(this.app, this.inkPathFor, this.store, scan, (s) => status.setText(s));
		el.empty();
		el.createEl("p", { text: t("legacyDone", { pdfs: r.pdfs, strokes: r.strokes, marks: r.marks }) });
		if (r.skipped) el.createEl("p", { text: t("legacySkipped", { n: r.skipped }), cls: "inkwell-legacy-note" });
		if (r.failed.length) {
			el.createEl("p", { text: t("legacyErrors", { n: r.failed.length }) });
			const ul = el.createEl("ul", { cls: "inkwell-legacy-missing" });
			for (const f of r.failed) ul.createEl("li", { text: f });
		}
		new Setting(el).addButton((b) => b.setCta().setButtonText(t("close")).onClick(() => this.close()));
		new Notice(t("legacyDone", { pdfs: r.pdfs, strokes: r.strokes, marks: r.marks }));
		this.busy = false;
	}
}
