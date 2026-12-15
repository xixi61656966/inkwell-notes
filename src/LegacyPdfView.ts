import { ItemView, TFile, ViewStateResult } from "obsidian";

/** View type used by an earlier version that showed PDFs in its own view. */
export const LEGACY_PDF_VIEW_TYPE = "inkwell-pdf";

/**
 * Inkwell now annotates PDFs inside Obsidian's own reader. A tab saved by the
 * earlier version reopens its PDF in the reader as soon as it is restored.
 */
export class LegacyPdfView extends ItemView {
	getViewType(): string {
		return LEGACY_PDF_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "PDF";
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const path = (state as { file?: unknown } | null)?.file;
		const file = typeof path === "string" ? this.app.vault.getAbstractFileByPath(path) : null;
		if (file instanceof TFile) {
			// Let this state change finish before replacing the view.
			window.setTimeout(() => void this.leaf.openFile(file), 0);
		}
	}
}
