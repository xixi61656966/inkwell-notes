import { setIcon } from "obsidian";
import { t } from "../i18n";
import { AUTO_COLOR, isHexColor, MAX_PALETTE } from "../palette";

export interface SwatchGridOptions {
	/** The editable palette (#rrggbb). */
	colors: readonly string[];
	/** Choices shown first that cannot be removed (the theme color). */
	fixed?: readonly string[];
	/** The color in use now. If it is in no list it is shown too, so it can be kept. */
	current: string;
	/** A swatch was chosen. */
	pick(color: string): void;
	/** A new color was made with "+": add it to the palette and use it. */
	add(color: string): void;
	/** A color was removed in edit mode. */
	remove(color: string): void;
}

/**
 * Color swatches with "+" (make a color, which is kept in the palette) and an
 * edit toggle: while editing, each palette color shows a × and a tap removes it.
 * Shared by the toolbar's color popover and the PDF mark editor.
 */
export class SwatchGrid {
	private editing = false;

	constructor(
		readonly el: HTMLElement,
		private options: SwatchGridOptions,
	) {
		el.addClass("inkwell-swatch-grid");
		this.render();
	}

	/** Shows new colors (after a change elsewhere), keeping edit mode. */
	update(options: SwatchGridOptions): void {
		this.options = options;
		this.render();
	}

	private render(): void {
		const { colors, fixed = [], current } = this.options;
		const el = this.el;
		el.empty();
		el.toggleClass("is-editing", this.editing);
		const shown = [...fixed, ...colors];
		const unsaved = current !== AUTO_COLOR && isHexColor(current) && !shown.includes(current) ? current : null;

		for (const c of fixed) this.swatch(c, false);
		for (const c of colors) this.swatch(c, true);
		// A color in use that is not in the palette (e.g. on an older mark): offer to keep it.
		if (unsaved && !this.editing) {
			const b = this.swatch(unsaved, false);
			b.addClass("is-unsaved");
			b.setAttribute("aria-label", t("keepColor"));
			b.setAttribute("title", t("keepColor"));
		}

		if (!this.editing) {
			const add = el.createEl("button", {
				cls: "inkwell-swatch inkwell-swatch-tool",
				attr: { "aria-label": t("swatchAdd"), title: t("swatchAdd") },
			});
			setIcon(add, "plus");
			add.toggleClass("is-disabled", colors.length >= MAX_PALETTE);
			const input = el.createEl("input", { cls: "inkwell-color-input", type: "color" });
			input.tabIndex = -1;
			input.value = isHexColor(current) ? current : "#7b2cff";
			input.addEventListener("change", () => this.options.add(input.value.toLowerCase()));
			add.addEventListener("click", (e) => {
				e.preventDefault();
				if (colors.length >= MAX_PALETTE) return;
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

		const edit = el.createEl("button", {
			cls: "inkwell-swatch inkwell-swatch-tool inkwell-swatch-edit",
			attr: { "aria-label": this.editing ? t("doneEditingColors") : t("editColors") },
		});
		edit.setAttribute("title", edit.getAttribute("aria-label") ?? "");
		setIcon(edit, this.editing ? "check" : "pencil");
		edit.toggleClass("is-active", this.editing);
		edit.addEventListener("click", (e) => {
			e.preventDefault();
			this.editing = !this.editing;
			this.render();
		});
	}

	private swatch(c: string, removable: boolean): HTMLButtonElement {
		const { current } = this.options;
		const b = this.el.createEl("button", {
			cls: "inkwell-swatch",
			attr: { "aria-label": c === AUTO_COLOR ? t("themeColor") : c },
		});
		const dot = b.createSpan({ cls: "inkwell-swatch-dot" });
		if (c !== AUTO_COLOR) {
			dot.style.setProperty("--inkwell-swatch", c);
			b.style.setProperty("--inkwell-swatch", c);
		}
		const canRemove = this.editing && removable && this.options.colors.length > 1;
		if (this.editing) {
			b.addClass(canRemove ? "is-removable" : "is-locked");
			if (canRemove) {
				setIcon(b.createSpan({ cls: "inkwell-swatch-remove" }), "x");
				b.setAttribute("aria-label", t("swatchRemove", { color: c }));
			}
		} else if (c === current) {
			b.addClass("is-active");
		}
		b.addEventListener("click", (e) => {
			e.preventDefault();
			if (!this.editing) {
				if (b.hasClass("is-unsaved")) this.options.add(c);
				else this.options.pick(c);
			} else if (canRemove) {
				this.options.remove(c);
			}
		});
		return b;
	}
}
