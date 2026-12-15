import { Component, setIcon } from "obsidian";
import { t } from "../i18n";
import { MARK_COLORS } from "../marks";
import { MARK_STYLES, MarkStyle } from "../model";
import { PEN_TYPES, PenType } from "../geometry";
import { FONT_SIZES } from "../objects";
import { AUTO_COLOR, isHexColor } from "../palette";
import type { InkwellSettings } from "../settings";
import {
	DEFAULT_HIGHLIGHTER_COLOR,
	DrawTool,
	HIGHLIGHTER_OPACITY,
	nearestPreset,
	previewThickness,
	Tool,
	WIDTH_PRESETS,
} from "../tools";

export interface ToolbarHost {
	settings: InkwellSettings;
	saveSettings(): Promise<void>;
}

export interface ToolbarButton {
	id: string;
	icon: string;
	label: string;
	onClick: () => void;
}

export interface ToolbarActions {
	undo(): void;
	redo(): void;
	/** Clears ink (after a confirming second tap). Omit to hide the button. */
	clear?: () => void;
	/** Whether there is anything to clear. */
	canClear?: () => boolean;
	/** Labels for the clear button (default: clear canvas). */
	clearLabel?: string;
	clearConfirmLabel?: string;
	/** Extra buttons in the last group (zoom, full screen, ...). */
	extra?: ToolbarButton[];
	/** Show the text-highlight tool (PDF only). */
	textTool?: boolean;
	/** Show a "read" tool that leaves the page to the PDF reader, and start with it (PDF only). */
	readTool?: boolean;
	/** Inserts a picture (button shown after the tools when given). */
	insertImage?: (anchor: HTMLElement) => void;
}

export interface StrokeStyle {
	color: string;
	width: number;
	opacity?: number;
	/** Pen type (pen tool only; "gel" is stored as no pen). */
	pen?: PenType;
}

type PopoverKind = "color" | "width";

/** Eraser radii offered in the toolbar (canvas units). */
const ERASER_SIZES = [6, 12, 20, 32];

/** Display name of a mark style in the current language. */
export function markStyleLabel(style: MarkStyle): string {
	return t(`style_${style}` as const);
}

/**
 * Floating toolbar:  pen · highlighter · eraser | color · width | undo · redo | [clear] [extras]
 * It sticks to the top of its scroll container. Tool, color and width live here
 * and are shared by every ink layer of the owning view.
 */
export class InkToolbar extends Component {
	readonly rowEl: HTMLElement;
	tool: Tool = "pen";
	/** The pen or highlighter that was last selected; color and width apply to it. */
	private lastDrawTool: DrawTool = "pen";
	private readonly buttons: Record<string, HTMLButtonElement> = {};
	/** The color and thickness buttons (with their separator). */
	private optionsEl!: HTMLElement;
	private popover: { kind: PopoverKind; el: HTMLElement; anchor: HTMLElement } | null = null;
	private clearArmed: number | null = null;
	private previewScale = 1;
	private canUndo = false;
	private canRedo = false;

	constructor(
		parent: HTMLElement,
		private readonly host: ToolbarHost,
		private readonly actions: ToolbarActions,
	) {
		super();
		this.rowEl = parent.createDiv({ cls: "inkwell-toolbar-row" });
	}

	onload(): void {
		this.build();
		// Tapping anywhere outside an open popover closes it.
		this.registerDomEvent(
			this.rowEl.ownerDocument,
			"pointerdown",
			(e) => {
				const p = this.popover;
				const target = e.target as Node | null;
				if (!p || !target) return;
				if (p.el.contains(target) || p.anchor.contains(target)) return;
				this.closePopover();
			},
			{ capture: true },
		);
		this.register(() => {
			if (this.clearArmed !== null) window.clearTimeout(this.clearArmed);
		});
		this.refresh();
	}

	private build(): void {
		const bar = this.rowEl.createDiv({ cls: "inkwell-toolbar", attr: { role: "toolbar" } });

		if (this.actions.readTool) {
			this.tool = "read";
			this.buttons.read = this.makeButton(bar, "mouse-pointer-2", t("readTool"), () => this.setTool("read"));
		}
		this.buttons.pen = this.makeButton(bar, "pencil", t("pen"), () => this.setTool("pen"));
		this.buttons.highlighter = this.makeButton(bar, "highlighter", t("highlighter"), () =>
			this.setTool("highlighter"),
		);
		// Each writing tool shows its current color under its icon.
		this.buttons.pen.createSpan({ cls: "inkwell-tool-swatch" });
		this.buttons.highlighter.createSpan({ cls: "inkwell-tool-swatch" });
		if (this.actions.textTool) {
			this.buttons.text = this.makeButton(bar, "text-select", t("textHighlight"), () => this.setTool("text"));
		}
		this.buttons.type = this.makeButton(bar, "type", t("textBox"), () => this.setTool("type"));
		this.buttons.eraser = this.makeButton(bar, "eraser", t("eraser"), () => this.setTool("eraser"));
		this.buttons.lasso = this.makeButton(bar, "lasso", t("lasso"), () => this.setTool("lasso"));
		const insertImage = this.actions.insertImage;
		if (insertImage) {
			const b = this.makeButton(bar, "image-plus", t("insertImage"), () => insertImage(b));
			this.buttons.image = b;
		}
		bar.createDiv({ cls: "inkwell-sep" });

		// Options of the current tool: color and thickness (or style / eraser size).
		// Hidden for tools that have none (lasso, reading).
		this.optionsEl = bar.createDiv({ cls: "inkwell-tool-options" });
		const colorBtn = this.makeButton(this.optionsEl, null, t("color"), () => this.togglePopover("color", colorBtn));
		colorBtn.addClass("inkwell-color-button");
		colorBtn.createSpan({ cls: "inkwell-swatch-dot" });
		this.buttons.color = colorBtn;

		const widthBtn = this.makeButton(this.optionsEl, null, t("width"), () => this.togglePopover("width", widthBtn));
		widthBtn.addClass("inkwell-width-button");
		widthBtn.createSpan({ cls: "inkwell-width-line" });
		// With the text tool this button picks the mark style instead; this shows it.
		widthBtn.createSpan({ cls: "inkwell-style-glyph", text: "Ab" });
		// With the eraser it picks the eraser's size and mode.
		setIcon(widthBtn.createSpan({ cls: "inkwell-eraser-glyph" }), "circle-dashed");
		// With the text box tool it picks the font size.
		widthBtn.createSpan({ cls: "inkwell-font-glyph", text: "A" });
		this.buttons.width = widthBtn;
		this.optionsEl.createDiv({ cls: "inkwell-sep" });

		this.buttons.undo = this.makeButton(bar, "undo-2", t("undo"), () => this.actions.undo());
		this.buttons.redo = this.makeButton(bar, "redo-2", t("redo"), () => this.actions.redo());

		const extra = this.actions.extra ?? [];
		if (this.actions.clear || extra.length) bar.createDiv({ cls: "inkwell-sep" });
		if (this.actions.clear) {
			this.buttons.clear = this.makeButton(bar, "trash-2", this.actions.clearLabel ?? t("clear"), () =>
				this.onClear(),
			);
		}
		for (const b of extra) this.buttons[b.id] = this.makeButton(bar, b.icon, b.label, b.onClick);
	}

	private makeButton(
		parent: HTMLElement,
		icon: string | null,
		label: string,
		onClick: () => void,
	): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "inkwell-button clickable-icon", attr: { "aria-label": label } });
		if (icon) setIcon(b, icon);
		this.registerDomEvent(b, "click", (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	/** Changes an extra button's icon and label (e.g. full screen on/off). */
	setButton(id: string, icon: string, label: string): void {
		const b = this.buttons[id];
		if (!b) return;
		setIcon(b, icon);
		b.setAttribute("aria-label", label);
	}

	setButtonDisabled(id: string, disabled: boolean): void {
		const b = this.buttons[id];
		if (b) b.disabled = disabled;
	}

	setButtonActive(id: string, active: boolean): void {
		this.buttons[id]?.toggleClass("is-active", active);
	}

	/** Uses a color picked while editing a mark for the next marks too. */
	rememberMarkColor(color: string): void {
		if (this.host.settings.markColor === color) return;
		this.host.settings.markColor = color;
		this.refresh();
		void this.host.saveSettings();
	}

	rememberMarkStyle(style: MarkStyle): void {
		if (this.host.settings.markStyle === style) return;
		this.host.settings.markStyle = style;
		this.refresh();
		void this.host.saveSettings();
	}

	// ----- Tool state -----

	/** The pen or highlighter whose color and width the toolbar shows. */
	get drawTool(): DrawTool {
		if (this.tool === "text") return "highlighter";
		return this.tool === "pen" || this.tool === "highlighter" ? this.tool : this.lastDrawTool;
	}

	eraserMode(): "partial" | "stroke" {
		return this.host.settings.eraserMode;
	}

	/** Colors offered for recoloring a lasso selection. */
	paletteColors(): string[] {
		return [AUTO_COLOR, ...this.host.settings.palette];
	}

	/** Select a tool from outside (e.g. back to reading after a gesture). */
	selectTool(tool: Tool): void {
		this.setTool(tool);
	}

	/** Color and size (canvas units) for new text boxes. */
	textStyle(): { color: string; size: number } {
		return { color: this.host.settings.textColor, size: this.host.settings.textSize };
	}

	strokeStyle(tool: DrawTool): StrokeStyle {
		const s = this.host.settings;
		if (tool === "pen") return { color: s.penColor, width: s.penWidth, pen: s.penType === "gel" ? undefined : s.penType };
		return { color: s.highlighterColor, width: s.highlighterWidth, opacity: HIGHLIGHTER_OPACITY };
	}

	private setTool(tool: Tool): void {
		this.tool = tool;
		if (tool === "pen" || tool === "highlighter") this.lastDrawTool = tool;
		this.closePopover();
		this.refresh();
		for (const fn of [...this.toolListeners]) fn(tool);
	}

	private readonly toolListeners = new Set<(tool: Tool) => void>();

	/** Calls `fn` whenever the tool changes; returns a function that stops it. */
	onToolChange(fn: (tool: Tool) => void): () => void {
		this.toolListeners.add(fn);
		return () => this.toolListeners.delete(fn);
	}

	/** Color and style for new text marks. */
	markStyle(): { color: string; style: MarkStyle } {
		return { color: this.host.settings.markColor, style: this.host.settings.markStyle };
	}

	/** The color the toolbar currently shows (and new strokes or marks use). */
	private currentColor(): string {
		if (this.tool === "type") return this.host.settings.textColor;
		return this.tool === "text" ? this.host.settings.markColor : this.strokeStyle(this.drawTool).color;
	}

	private setToolColor(color: string): void {
		const tool = this.drawTool;
		if (this.tool === "type") this.host.settings.textColor = color;
		else if (this.tool === "text") this.host.settings.markColor = color;
		else if (tool === "pen") this.host.settings.penColor = color;
		else this.host.settings.highlighterColor = color;
		// Picking a color while erasing switches back to drawing; the text and read tools stay.
		if (this.tool === "eraser") this.tool = tool;
		this.refresh();
		void this.host.saveSettings();
	}

	private setToolWidth(width: number): void {
		const tool = this.drawTool;
		if (tool === "pen") this.host.settings.penWidth = width;
		else this.host.settings.highlighterWidth = width;
		this.tool = tool;
		this.refresh();
		void this.host.saveSettings();
	}

	/** Updates undo/redo availability and the scale used for the thickness preview. */
	update(state: { canUndo?: boolean; canRedo?: boolean; previewScale?: number }): void {
		if (state.canUndo !== undefined) this.canUndo = state.canUndo;
		if (state.canRedo !== undefined) this.canRedo = state.canRedo;
		if (state.previewScale !== undefined && state.previewScale > 0) this.previewScale = state.previewScale;
		this.refresh();
	}

	/** Re-reads colors and widths from settings (after they change elsewhere). */
	refresh(): void {
		if (!this.buttons.pen) return;
		for (const tool of ["read", "pen", "highlighter", "text", "type", "eraser", "lasso"] as const) {
			this.buttons[tool]?.toggleClass("is-active", this.tool === tool);
		}
		const tool = this.drawTool;
		const { width } = this.strokeStyle(tool);
		const color = this.currentColor();
		for (const writer of ["pen", "highlighter"] as const) {
			const c = this.strokeStyle(writer).color;
			if (c === AUTO_COLOR) this.buttons[writer].style.removeProperty("--inkwell-tool-color");
			else this.buttons[writer].style.setProperty("--inkwell-tool-color", c);
		}
		const textMode = this.tool === "text";
		const eraserMode = this.tool === "eraser";
		const fontMode = this.tool === "type";
		// Only tools with options show the color / thickness group.
		this.optionsEl.toggleClass("is-hidden", this.tool === "lasso" || this.tool === "read");
		this.buttons.color.toggleClass("is-hidden", eraserMode);
		this.buttons.width.toggleClass("is-style-mode", textMode);
		this.buttons.width.toggleClass("is-eraser-mode", eraserMode);
		this.buttons.width.toggleClass("is-font-mode", fontMode);
		this.buttons.width.setAttribute(
			"aria-label",
			textMode ? t("markStyle") : eraserMode ? t("eraserOptions") : fontMode ? t("fontSize") : t("width"),
		);
		const fontGlyph = this.buttons.width.querySelector<HTMLElement>(".inkwell-font-glyph");
		if (fontGlyph) {
			const tc = this.host.settings.textColor;
			if (tc === AUTO_COLOR) fontGlyph.style.removeProperty("--inkwell-swatch");
			else fontGlyph.style.setProperty("--inkwell-swatch", tc);
		}
		const glyph = this.buttons.width.querySelector<HTMLElement>(".inkwell-style-glyph");
		if (glyph) {
			glyph.className = `inkwell-style-glyph is-${this.host.settings.markStyle}`;
			glyph.style.setProperty("--inkwell-swatch", this.host.settings.markColor);
		}
		const dot = this.buttons.color.querySelector<HTMLElement>(".inkwell-swatch-dot");
		if (dot) {
			if (color === AUTO_COLOR) dot.style.removeProperty("--inkwell-swatch");
			else dot.style.setProperty("--inkwell-swatch", color);
		}
		const line = this.buttons.width.querySelector<HTMLElement>(".inkwell-width-line");
		if (line) {
			line.style.height = `${previewThickness(width, this.previewScale, 8)}px`;
			if (color === AUTO_COLOR) line.style.removeProperty("--inkwell-swatch");
			else line.style.setProperty("--inkwell-swatch", color);
			line.style.opacity = tool === "highlighter" ? "0.6" : "1";
		}
		this.buttons.undo.disabled = !this.canUndo;
		this.buttons.redo.disabled = !this.canRedo;
		const clear = this.buttons.clear;
		if (clear) {
			const armed = this.clearArmed !== null;
			clear.toggleClass("is-armed", armed);
			clear.setAttribute(
				"aria-label",
				armed
					? (this.actions.clearConfirmLabel ?? t("clearConfirm"))
					: (this.actions.clearLabel ?? t("clear")),
			);
		}
	}

	/** Closes an open popover; returns true if there was one (so Escape can stop there). */
	handleEscape(): boolean {
		if (!this.popover) return false;
		this.closePopover();
		return true;
	}

	// ----- Popovers (color and width) -----

	private togglePopover(kind: PopoverKind, anchor: HTMLElement): void {
		const same = this.popover?.kind === kind;
		this.closePopover();
		if (same) return;
		const styleMode = kind === "width" && this.tool === "text";
		const eraserMode = kind === "width" && this.tool === "eraser";
		const fontMode = kind === "width" && this.tool === "type";
		const variant = styleMode ? "style" : eraserMode ? "eraser" : fontMode ? "font" : kind;
		const el = this.rowEl.createDiv({ cls: `inkwell-popover inkwell-popover-${variant}` });
		if (kind === "color") this.fillColorPopover(el);
		else if (styleMode) this.fillStylePopover(el);
		else if (eraserMode) this.fillEraserPopover(el);
		else if (fontMode) this.fillFontPopover(el);
		else this.fillWidthPopover(el);
		// Center under the button, kept inside the toolbar row.
		const row = this.rowEl.getBoundingClientRect();
		const a = anchor.getBoundingClientRect();
		// Open below the button, or above it when the toolbar sits low in the window.
		const winH = this.rowEl.ownerDocument.defaultView?.innerHeight ?? 10000;
		const below = a.bottom + 6 + el.offsetHeight <= winH - 8;
		el.style.top = below ? `${a.bottom - row.top + 6}px` : `${a.top - row.top - 6 - el.offsetHeight}px`;
		const left = a.left + a.width / 2 - row.left - el.offsetWidth / 2;
		el.style.left = `${Math.max(4, Math.min(left, row.width - el.offsetWidth - 4))}px`;
		this.popover = { kind, el, anchor };
		anchor.addClass("is-open");
	}

	closePopover(): void {
		if (!this.popover) return;
		this.popover.anchor.removeClass("is-open");
		this.popover.el.remove();
		this.popover = null;
	}

	private fillColorPopover(el: HTMLElement): void {
		const tool = this.drawTool;
		const current = this.currentColor();
		const palette = this.host.settings.palette;
		const colors =
			this.tool === "text"
				? [...MARK_COLORS, ...palette.filter((c) => !MARK_COLORS.includes(c))]
				: tool === "highlighter" && this.tool !== "type"
					? [DEFAULT_HIGHLIGHTER_COLOR, ...palette.filter((c) => c !== DEFAULT_HIGHLIGHTER_COLOR)]
					: [AUTO_COLOR, ...palette];
		const grid = el.createDiv({ cls: "inkwell-swatch-grid" });
		let matched = false;
		for (const c of colors) {
			const b = grid.createEl("button", {
				cls: "inkwell-swatch",
				attr: { "aria-label": c === AUTO_COLOR ? t("themeColor") : c },
			});
			const dot = b.createSpan({ cls: "inkwell-swatch-dot" });
			if (c !== AUTO_COLOR) dot.style.setProperty("--inkwell-swatch", c);
			if (c === current) {
				b.addClass("is-active");
				matched = true;
			}
			b.addEventListener("click", () => {
				this.setToolColor(c);
				this.closePopover();
			});
		}

		// Any other color, through the system color picker.
		const custom = grid.createEl("button", {
			cls: "inkwell-swatch inkwell-swatch-custom",
			attr: { "aria-label": t("customColor") },
		});
		const customDot = custom.createSpan({ cls: "inkwell-swatch-dot" });
		if (matched) customDot.addClass("is-rainbow");
		else {
			custom.addClass("is-active");
			customDot.style.setProperty("--inkwell-swatch", current);
		}
		const input = el.createEl("input", { cls: "inkwell-color-input", type: "color" });
		input.tabIndex = -1;
		input.value = isHexColor(current) ? current : "#000000";
		input.addEventListener("input", () => this.setToolColor(input.value.toLowerCase()));
		input.addEventListener("change", () => this.closePopover());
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

	private fillStylePopover(el: HTMLElement): void {
		const current = this.host.settings.markStyle;
		const color = this.host.settings.markColor;
		for (const style of MARK_STYLES) {
			const b = el.createEl("button", {
				cls: "inkwell-style-option",
				attr: { "aria-label": markStyleLabel(style), title: markStyleLabel(style) },
			});
			if (style === current) b.addClass("is-active");
			const glyph = b.createSpan({ cls: `inkwell-style-glyph is-${style}`, text: "Ab" });
			glyph.style.setProperty("--inkwell-swatch", color);
			b.addEventListener("click", () => {
				this.host.settings.markStyle = style;
				this.refresh();
				void this.host.saveSettings();
				this.closePopover();
			});
		}
	}

	/** Text box font sizes, each shown as a letter of that size. */
	private fillFontPopover(el: HTMLElement): void {
		const s = this.host.settings;
		for (const size of FONT_SIZES) {
			const b = el.createEl("button", { cls: "inkwell-font-option", attr: { "aria-label": `${t("fontSize")} ${size}` } });
			b.toggleClass("is-active", Math.abs(s.textSize - size) < 0.5);
			const glyph = b.createSpan({ cls: "inkwell-font-sample", text: "A" });
			glyph.style.fontSize = `${Math.min(28, Math.max(10, size * this.previewScale))}px`;
			b.addEventListener("click", () => {
				s.textSize = size;
				void this.host.saveSettings();
				this.closePopover();
			});
		}
	}

	/** Eraser: whole strokes or only what it touches, and its size. */
	private fillEraserPopover(el: HTMLElement): void {
		const s = this.host.settings;
		const modes = el.createDiv({ cls: "inkwell-eraser-modes" });
		for (const mode of ["partial", "stroke"] as const) {
			const b = modes.createEl("button", { cls: "inkwell-eraser-mode", text: t(mode === "partial" ? "eraserPartial" : "eraserStroke") });
			b.toggleClass("is-active", s.eraserMode === mode);
			b.addEventListener("click", () => {
				s.eraserMode = mode;
				void this.host.saveSettings();
				this.closePopover();
			});
		}
		const sizes = el.createDiv({ cls: "inkwell-eraser-sizes" });
		for (const r of ERASER_SIZES) {
			const b = sizes.createEl("button", { cls: "inkwell-width-option", attr: { "aria-label": `${t("eraser")} ${r}` } });
			b.toggleClass("is-active", Math.abs(s.eraserRadius - r) < 0.5);
			const dot = b.createSpan({ cls: "inkwell-eraser-dot" });
			const d = Math.min(30, Math.max(6, r * 2 * this.previewScale));
			dot.style.width = dot.style.height = `${d}px`;
			b.addEventListener("click", () => {
				s.eraserRadius = r;
				void this.host.saveSettings();
				this.closePopover();
			});
		}
	}

	private fillWidthPopover(el: HTMLElement): void {
		const tool = this.drawTool;
		const { color, width } = this.strokeStyle(tool);
		const presets = WIDTH_PRESETS[tool];
		if (tool === "pen") {
			// Pen types first, then the thickness presets on a second row.
			el.addClass("has-pens");
			const pens = el.createDiv({ cls: "inkwell-pen-types" });
			for (const pen of PEN_TYPES) {
				const b = pens.createEl("button", { cls: "inkwell-pen-type", text: t(`pen_${pen}` as const) });
				b.toggleClass("is-active", this.host.settings.penType === pen);
				b.addEventListener("click", () => {
					this.host.settings.penType = pen;
					void this.host.saveSettings();
					this.closePopover();
				});
			}
			el = el.createDiv({ cls: "inkwell-width-row" });
		}
		const active = nearestPreset(tool, width);
		const shown =
			color === AUTO_COLOR
				? getComputedStyle(this.rowEl).getPropertyValue("--text-normal").trim() || "#222"
				: color;
		presets.forEach((w, i) => {
			const b = el.createEl("button", {
				cls: "inkwell-width-option",
				attr: { "aria-label": `${t("width")} ${i + 1}` },
			});
			if (i === active) b.addClass("is-active");
			const line = b.createSpan({ cls: "inkwell-width-line" });
			line.style.height = `${previewThickness(w, this.previewScale, 14)}px`;
			line.style.setProperty("--inkwell-swatch", shown);
			if (tool === "highlighter") line.style.opacity = String(HIGHLIGHTER_OPACITY + 0.25);
			b.addEventListener("click", () => {
				this.setToolWidth(w);
				this.closePopover();
			});
		});
	}

	// ----- Clear -----

	/** First tap arms the button (it turns red); a second tap within 3 s clears. Undo restores. */
	private onClear(): void {
		const clear = this.actions.clear;
		if (!clear) return;
		if (this.clearArmed === null) {
			if (this.actions.canClear && !this.actions.canClear()) return;
			this.clearArmed = window.setTimeout(() => {
				this.clearArmed = null;
				this.refresh();
			}, 3000);
			this.refresh();
			return;
		}
		window.clearTimeout(this.clearArmed);
		this.clearArmed = null;
		this.refresh();
		clear();
	}
}
