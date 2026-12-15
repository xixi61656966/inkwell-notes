import { setIcon } from "obsidian";
import { t } from "../i18n";
import { DEFAULT_MARK_COLOR, excerpt, MARK_COLORS, MarkEntry, markStyleOf } from "../marks";
import { MARK_STYLES, MarkStyle, Stroke } from "../model";
import { isHexColor } from "../palette";
import { markStyleLabel } from "./InkToolbar";

export type MarkPatch = Partial<Pick<Stroke, "color" | "style" | "note" | "sideNote">>;

export interface MarkEditorActions {
	/** Apply a change right away (the view repaints; undo records the whole session on close). */
	change(patch: MarkPatch): void;
	copyText(): void;
	copyQuote(): void;
	remove(): void;
}

/**
 * Floating editor for one text mark: style, color, the quoted text, Note and
 * Side note, copy and delete. In compact form (right after highlighting) the
 * note fields stay folded until "Note" is pressed.
 */
export class MarkEditor {
	readonly el: HTMLElement;
	private mark: Stroke;
	private noteTimer: number | null = null;
	private pending: MarkPatch = {};

	constructor(
		parent: HTMLElement,
		mark: Stroke,
		private readonly page: number,
		private readonly actions: MarkEditorActions,
		private compact: boolean,
	) {
		this.mark = mark;
		this.el = parent.createDiv({ cls: "inkwell-mark-editor", attr: { role: "dialog", "aria-label": t("editMark") } });
		this.render();
	}

	get markId(): string {
		return this.mark.id;
	}

	/** Shows a newer version of the mark (after a change or a sync). */
	update(mark: Stroke): void {
		this.mark = mark;
		this.render();
	}

	/** Places the editor near a point (in coordinates of the parent), kept inside it. */
	placeAt(x: number, y: number): void {
		const parent = this.el.parentElement;
		if (!parent) return;
		const pw = parent.clientWidth;
		const ph = parent.clientHeight;
		const w = this.el.offsetWidth;
		const h = this.el.offsetHeight;
		this.el.style.left = `${Math.max(8, Math.min(x, pw - w - 8))}px`;
		this.el.style.top = `${Math.max(8, Math.min(y, ph - h - 8))}px`;
	}

	/** Sends any typed text that is still waiting to be applied. */
	flush(): void {
		if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
		this.noteTimer = null;
		if (Object.keys(this.pending).length) {
			const patch = this.pending;
			this.pending = {};
			this.actions.change(patch);
		}
	}

	destroy(): void {
		this.flush();
		this.el.remove();
	}

	private render(): void {
		// Keep text fields as they are while the user types in them.
		const active = this.el.ownerDocument.activeElement;
		if (active instanceof HTMLTextAreaElement && this.el.contains(active)) {
			this.renderChrome();
			return;
		}
		this.el.empty();
		this.el.toggleClass("is-compact", this.compact);
		this.el.style.setProperty("--inkwell-swatch", this.mark.color);

		// Header: the mark's color, what this is, and where.
		const head = this.el.createDiv({ cls: "inkwell-mark-head" });
		head.createSpan({ cls: "inkwell-mark-head-dot" });
		head.createSpan({ cls: "inkwell-mark-head-title", text: t("editMark") });
		head.createSpan({ cls: "inkwell-mark-head-page", text: t("pageN", { page: this.page }) });

		this.el.createDiv({ cls: "inkwell-mark-chrome" });
		this.renderChrome();

		if (!this.compact) {
			if (this.mark.text) {
				const quote = this.el.createDiv({ cls: "inkwell-mark-quote" });
				setIcon(quote.createSpan({ cls: "inkwell-mark-quote-icon" }), "quote");
				quote.createSpan({ cls: "inkwell-mark-quote-text", text: this.mark.text });
			}
			this.noteField(t("markNote"), "note", this.mark.note ?? "");
			this.noteField(t("markSideNote"), "sideNote", this.mark.sideNote ?? "");
		}

		// Footer: helpful actions on the left, delete apart on the right.
		const footer = this.el.createDiv({ cls: "inkwell-mark-actions" });
		const main = footer.createDiv({ cls: "inkwell-mark-actions-main" });
		if (this.compact) {
			const add = this.actionButton(main, "message-square-plus", t("markAddNote"), () => {
				this.compact = false;
				this.render();
				this.el.querySelector<HTMLTextAreaElement>("textarea")?.focus();
			});
			add.addClass("is-primary");
		}
		if (this.mark.text) {
			this.actionButton(main, "copy", t("copyText"), () => this.actions.copyText());
			this.actionButton(main, "quote", t("copyQuoteShort"), () => this.actions.copyQuote(), t("copyQuote"));
		}
		const del = this.actionButton(footer, "trash-2", "", () => this.actions.remove(), t("deleteHighlight"));
		del.addClass("is-danger");
	}

	/** Style and color rows (re-rendered on every change). */
	private renderChrome(): void {
		const chrome = this.el.querySelector<HTMLElement>(".inkwell-mark-chrome");
		if (!chrome) return;
		chrome.empty();
		this.el.style.setProperty("--inkwell-swatch", this.mark.color);
		const current = markStyleOf(this.mark);
		chrome.createDiv({ cls: "inkwell-mark-section-label", text: t("markStyle") });
		const styles = chrome.createDiv({ cls: "inkwell-mark-row inkwell-mark-styles" });
		for (const style of MARK_STYLES) {
			const b = styles.createEl("button", {
				cls: "inkwell-style-option",
				attr: { "aria-label": markStyleLabel(style), title: markStyleLabel(style) },
			});
			b.toggleClass("is-active", style === current);
			const glyph = b.createSpan({ cls: `inkwell-style-glyph is-${style}`, text: "Ab" });
			glyph.style.setProperty("--inkwell-swatch", this.mark.color);
			b.addEventListener("click", () => this.apply({ style: style as MarkStyle }));
		}
		chrome.createDiv({ cls: "inkwell-mark-section-label", text: t("color") });
		const colors = chrome.createDiv({ cls: "inkwell-mark-row inkwell-mark-colors" });
		const choices = MARK_COLORS.includes(this.mark.color) ? MARK_COLORS : [...MARK_COLORS, this.mark.color];
		for (const c of choices) {
			const b = colors.createEl("button", { cls: "inkwell-swatch", attr: { "aria-label": c } });
			b.toggleClass("is-active", c === this.mark.color);
			b.createSpan({ cls: "inkwell-swatch-dot" }).style.setProperty("--inkwell-swatch", c);
			b.addEventListener("click", () => this.apply({ color: c }));
		}
		const custom = colors.createEl("button", { cls: "inkwell-swatch", attr: { "aria-label": t("customColor") } });
		custom.createSpan({ cls: "inkwell-swatch-dot is-rainbow" });
		const input = colors.createEl("input", { cls: "inkwell-color-input", type: "color" });
		input.value = isHexColor(this.mark.color) ? this.mark.color : DEFAULT_MARK_COLOR;
		input.addEventListener("change", () => this.apply({ color: input.value.toLowerCase() }));
		custom.addEventListener("click", () => {
			if (typeof input.showPicker === "function") {
				try {
					input.showPicker();
					return;
				} catch {
					// Fall back to click() below.
				}
			}
			input.click();
		});
	}

	private apply(patch: MarkPatch): void {
		this.flush();
		this.actions.change(patch);
	}

	private noteField(label: string, key: "note" | "sideNote", value: string): void {
		const wrap = this.el.createEl("label", { cls: "inkwell-mark-field" });
		wrap.createSpan({ cls: "inkwell-mark-field-label", text: label });
		const area = wrap.createEl("textarea", { attr: { rows: key === "note" ? "3" : "2" } });
		area.value = value;
		area.addEventListener("input", () => {
			this.pending[key] = area.value;
			if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
			this.noteTimer = window.setTimeout(() => this.flush(), 400);
		});
		area.addEventListener("blur", () => this.flush());
		// Typing must not trigger Obsidian or plugin shortcuts.
		area.addEventListener("keydown", (e) => e.stopPropagation());
	}

	/** A footer button; `label` is shown (none for icon-only), `title` is the full description. */
	private actionButton(
		parent: HTMLElement,
		icon: string,
		label: string,
		onClick: () => void,
		title = label,
	): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "inkwell-mark-action", attr: { "aria-label": title, title } });
		setIcon(b.createSpan({ cls: "inkwell-mark-action-icon" }), icon);
		if (label) b.createSpan({ text: label });
		else b.addClass("is-icon");
		b.addEventListener("click", (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	get pageNumber(): number {
		return this.page;
	}
}

/** Fills a side card (shown beside the page) for one mark. */
export function fillSideCard(card: HTMLElement, page: number, mark: Stroke, editing: boolean): void {
	card.empty();
	card.style.setProperty("--inkwell-swatch", mark.color);
	const meta = card.createDiv({ cls: "inkwell-side-meta" });
	meta.createSpan({ text: t("pageN", { page }) });
	meta.createSpan({ cls: "inkwell-side-kind", text: markStyleLabel(markStyleOf(mark)) });
	if (mark.text) section(card, t("markQuote"), excerpt(mark.text, 160), false);
	section(card, t("markNote"), mark.note || (editing ? "" : t("markClickToAdd")), !mark.note);
	section(card, t("markSideNote"), mark.sideNote || (editing ? "" : t("markClickToAdd")), !mark.sideNote);
}

function section(card: HTMLElement, label: string, value: string, empty: boolean): void {
	if (!value) return;
	const s = card.createDiv({ cls: "inkwell-side-section" });
	s.createSpan({ cls: "inkwell-side-label", text: label });
	s.createSpan({ cls: `inkwell-side-value${empty ? " is-empty" : ""}`, text: value });
}

export interface MarkListActions {
	open(entry: MarkEntry): void;
	close(): void;
}

/** Side panel listing every mark of the PDF, with search. */
export class MarkListPanel {
	readonly el: HTMLElement;
	private readonly listEl: HTMLElement;
	private readonly titleEl: HTMLElement;
	private query = "";
	private entries: MarkEntry[] = [];
	private activeId: string | null = null;

	constructor(
		parent: HTMLElement,
		private readonly actions: MarkListActions,
		private readonly filter: (entries: MarkEntry[], query: string) => MarkEntry[],
	) {
		this.el = parent.createDiv({ cls: "inkwell-mark-panel", attr: { "aria-label": t("markList") } });
		const header = this.el.createDiv({ cls: "inkwell-mark-panel-header" });
		this.titleEl = header.createEl("strong");
		const close = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("close") } });
		setIcon(close, "x");
		close.addEventListener("click", () => this.actions.close());
		const search = this.el.createEl("input", {
			cls: "inkwell-mark-search",
			type: "search",
			attr: { placeholder: t("markSearch") },
		});
		search.addEventListener("input", () => {
			this.query = search.value;
			this.renderList();
		});
		search.addEventListener("keydown", (e) => e.stopPropagation());
		this.listEl = this.el.createDiv({ cls: "inkwell-mark-list" });
	}

	setEntries(entries: MarkEntry[], activeId: string | null): void {
		this.entries = entries;
		this.activeId = activeId;
		this.renderList();
	}

	destroy(): void {
		this.el.remove();
	}

	private renderList(): void {
		this.titleEl.setText(t("markListTitle", { count: this.entries.length }));
		this.listEl.empty();
		const shown = this.filter(this.entries, this.query);
		if (shown.length === 0) {
			this.listEl.createDiv({
				cls: "inkwell-mark-empty",
				text: this.query ? t("markListNoMatch") : t("markListEmpty"),
			});
			return;
		}
		for (const entry of shown) {
			const { page, mark } = entry;
			const card = this.listEl.createEl("button", { cls: "inkwell-mark-card" });
			card.style.setProperty("--inkwell-swatch", mark.color);
			card.toggleClass("is-active", mark.id === this.activeId);
			const meta = card.createDiv({ cls: "inkwell-mark-card-meta" });
			meta.createEl("b", { text: `p.${page}` });
			meta.createSpan({ text: markStyleLabel(markStyleOf(mark)) });
			if (mark.text) card.createDiv({ cls: "inkwell-mark-card-quote", text: excerpt(mark.text, 140) });
			if (mark.note) card.createDiv({ cls: "inkwell-mark-card-note", text: excerpt(mark.note, 140) });
			if (mark.sideNote) card.createDiv({ cls: "inkwell-mark-card-side", text: excerpt(mark.sideNote, 100) });
			card.addEventListener("click", () => this.actions.open(entry));
		}
	}
}
