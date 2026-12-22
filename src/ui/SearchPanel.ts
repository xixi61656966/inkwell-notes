import { setIcon } from "obsidian";
import { t } from "../i18n";
import { Section, sectionOf } from "../outline";
import { HitContext } from "../textSearch";

export interface SearchResult {
	page: number;
	/** Top of the match on its page (page units), to find its chapter. */
	y: number;
	context: HitContext;
}

export interface SearchPanelActions {
	/** The query changed (already debounced); "" clears the search. */
	search(query: string): void;
	/** Show result `index` in the reader. */
	open(index: number): void;
	/** The pointer rests on result `index` (its row is `row`): show a preview beside the panel. */
	preview(index: number, row: HTMLElement): void;
	/** The pointer left the result rows. */
	previewEnd(): void;
	close(): void;
}

/** Results listed at most; the count still says how many there are. */
const MAX_LISTED = 500;

/**
 * Floating panel to search the PDF's text: a field, a status line, previous
 * and next buttons, and the matches with a little text around them, grouped
 * under the PDF's own chapters (its outline) when it has one.
 */
export class SearchPanel {
	readonly el: HTMLElement;
	private readonly input: HTMLInputElement;
	private readonly statusEl: HTMLElement;
	private readonly listEl: HTMLElement;
	private results: SearchResult[] = [];
	/** The query and number of results the list shows, to tell when it must be redrawn. */
	private query = "";
	private listed = -1;
	private sections: Section[] = [];
	/** Sections whose results are folded away (by section index; -1 = before the first). */
	private readonly folded = new Set<number>();
	private current = -1;
	private timer: number | null = null;

	constructor(
		parent: HTMLElement,
		private readonly actions: SearchPanelActions,
		query: string,
	) {
		this.el = parent.createDiv({ cls: "inkwell-mark-panel inkwell-search-panel", attr: { role: "search" } });
		const header = this.el.createDiv({ cls: "inkwell-mark-panel-header", attr: { title: t("dragPanelHint") } });
		header.createEl("strong", { cls: "inkwell-mark-panel-title", text: t("searchPdf") });
		const close = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("close") } });
		setIcon(close, "x");
		close.addEventListener("click", () => this.actions.close());

		const row = this.el.createDiv({ cls: "inkwell-search-row" });
		const field = row.createDiv({ cls: "inkwell-search-field" });
		setIcon(field.createSpan({ cls: "inkwell-search-icon" }), "search");
		this.input = field.createEl("input", {
			cls: "inkwell-mark-search",
			type: "search",
			attr: { placeholder: t("searchPdfPlaceholder"), enterkeyhint: "search" },
		});
		this.input.value = query;
		const prev = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("searchPrev") } });
		setIcon(prev, "chevron-up");
		prev.addEventListener("click", () => this.step(-1));
		const next = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("searchNext") } });
		setIcon(next, "chevron-down");
		next.addEventListener("click", () => this.step(1));

		this.input.addEventListener("input", () => {
			if (this.timer !== null) window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => {
				this.timer = null;
				this.actions.search(this.input.value);
			}, 250);
		});
		this.input.addEventListener("keydown", (e) => {
			// Typing must not trigger Obsidian or plugin shortcuts.
			e.stopPropagation();
			if (e.key === "Enter") {
				e.preventDefault();
				if (this.timer !== null) {
					// Search right away for what was just typed.
					window.clearTimeout(this.timer);
					this.timer = null;
					this.actions.search(this.input.value);
				} else this.step(e.shiftKey ? -1 : 1);
			} else if (e.key === "Escape") {
				e.preventDefault();
				this.actions.close();
			}
		});

		this.statusEl = this.el.createDiv({ cls: "inkwell-search-status" });
		this.listEl = this.el.createDiv({ cls: "inkwell-mark-list inkwell-search-list" });
		this.listEl.addEventListener("pointerleave", () => this.actions.previewEnd());
	}

	focus(): void {
		this.input.focus();
		this.input.select();
	}

	destroy(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.el.remove();
	}

	/** The PDF's chapters, to group results under (may arrive after the first results). */
	setSections(sections: Section[]): void {
		this.sections = sections;
		this.folded.clear();
		this.renderList();
	}

	/**
	 * Shows the results found so far. While searching, `progress` gives the
	 * pages read; `query` is "" when there is nothing to search for.
	 */
	setResults(query: string, results: readonly SearchResult[], progress: { done: number; total: number } | null): void {
		this.results = [...results];
		if (!query.trim()) this.statusEl.setText("");
		else {
			const count =
				results.length === 0
					? progress
						? ""
						: t("searchNone")
					: t("searchCount", { n: results.length }) +
						(results.length > MAX_LISTED ? ` · ${t("searchListed", { n: MAX_LISTED })}` : "");
			const reading = progress ? t("searchProgress", { done: progress.done, total: progress.total }) : "";
			this.statusEl.setText([count, reading].filter(Boolean).join(" · "));
		}
		// A new query always gets a new list, even when it has as many results as the last one.
		const fresh = query !== this.query;
		if (fresh) {
			this.query = query;
			this.current = -1;
		}
		if (fresh || Math.min(results.length, MAX_LISTED) !== this.listed) this.renderList();
		if (fresh) this.listEl.scrollTop = 0;
	}

	/** Marks result `index` as the one shown. */
	setCurrent(index: number): void {
		this.current = index;
		this.listEl.querySelectorAll(".inkwell-search-hit.is-active").forEach((el) => el.removeClass("is-active"));
		const row = this.listEl.querySelector<HTMLElement>(`[data-index="${index}"]`);
		row?.addClass("is-active");
		row?.scrollIntoView({ block: "nearest" });
	}

	private step(by: number): void {
		const n = this.results.length;
		if (!n) return;
		const next = this.current < 0 ? (by > 0 ? 0 : n - 1) : (this.current + by + n) % n;
		this.actions.open(next);
	}

	private renderList(): void {
		const scroll = this.listEl.scrollTop;
		this.listEl.empty();
		const shown = this.results.slice(0, MAX_LISTED);
		this.listed = shown.length;
		// Results come in page order, and sections are in page order: each group is one run.
		let group = Number.NaN;
		let body: HTMLElement = this.listEl;
		shown.forEach((r, i) => {
			const s = this.sections.length ? sectionOf(this.sections, r.page, r.y) : -2;
			if (s !== group) {
				group = s;
				body = s === -2 ? this.listEl : this.groupEl(s, shown.filter((x) => sectionOf(this.sections, x.page, x.y) === s).length);
			}
			const row = body.createEl("button", { cls: "inkwell-search-hit", attr: { "data-index": String(i) } });
			row.toggleClass("is-active", i === this.current);
			row.createSpan({ cls: "inkwell-search-page", text: `p.${r.page}` });
			const text = row.createSpan({ cls: "inkwell-search-context" });
			text.appendText(r.context.before);
			text.createEl("mark", { text: r.context.match });
			text.appendText(r.context.after);
			row.addEventListener("click", () => this.actions.open(i));
			row.addEventListener("pointerenter", () => this.actions.preview(i, row));
		});
		this.listEl.scrollTop = scroll;
	}

	/** A chapter heading (click to fold) and the element its results go in. */
	private groupEl(s: number, count: number): HTMLElement {
		const section = this.sections[s];
		const wrap = this.listEl.createDiv({ cls: "inkwell-search-group" });
		const head = wrap.createEl("button", { cls: "inkwell-search-section" });
		const icon = head.createSpan({ cls: "inkwell-search-fold" });
		setIcon(icon, "chevron-down");
		const titles = head.createSpan({ cls: "inkwell-search-section-titles", attr: { title: section ? [...section.parents, section.title].join(" › ") : "" } });
		if (section?.parents.length) titles.createSpan({ cls: "inkwell-search-section-path", text: section.parents.join(" › ") });
		titles.createSpan({ cls: "inkwell-search-section-title", text: section ? section.title : t("searchBeforeOutline") });
		head.createSpan({ cls: "inkwell-search-section-count", text: String(count) });
		const body = wrap.createDiv({ cls: "inkwell-search-group-body" });
		wrap.toggleClass("is-folded", this.folded.has(s));
		head.addEventListener("click", () => {
			if (this.folded.has(s)) this.folded.delete(s);
			else this.folded.add(s);
			wrap.toggleClass("is-folded", this.folded.has(s));
		});
		return body;
	}
}
