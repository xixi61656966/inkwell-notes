import { setIcon } from "obsidian";
import { Rect } from "../floating";
import { t } from "../i18n";
import { makeDraggable } from "./drag";

export interface ClipWindowHost {
	/** The region of page `page` drawn `cssWidth` CSS pixels wide (sharp on high-density screens). */
	render(page: number, region: Rect, cssWidth: number): Promise<HTMLCanvasElement | null>;
	/** Scroll the reader to the region. */
	locate(page: number, region: Rect): void;
	/** Bring this window in front of the others. */
	focus(win: ClipWindow): void;
	/** Remember the see-through setting for the next windows. */
	saveOpacity(value: number): void;
	/** Open this clip in a window of its own (which can go on another screen). */
	popOut(win: ClipWindow): void;
	close(win: ClipWindow): void;
}

/** CSS pixels per page unit at 100% (a PDF point is 1/72 inch, a CSS pixel 1/96 inch). */
const ACTUAL_SIZE = 96 / 72;
/** Narrow enough for small clips, wide enough for the header buttons. */
const MIN_WIDTH = 210;
const HEADER_HEIGHT = 32;
/** Space kept free above the reader's bottom edge for Inkwell's toolbar. */
const BOTTOM_ROOM = 72;

/**
 * A floating window showing one region of a PDF page, to keep a figure next
 * to the text that describes it. Drag its header to move it, drag its corner
 * (or use − / +, or Ctrl + wheel) to zoom; the picture keeps its shape and is
 * redrawn sharp at the new size.
 */
export class ClipWindow {
	readonly el: HTMLElement;
	private readonly body: HTMLElement;
	private readonly zoomLabel: HTMLElement;
	private canvas: HTMLCanvasElement | null = null;
	private readonly opacityRow: HTMLElement;
	private width: number;
	private renderTimer: number | null = null;
	/** Bumped for every redraw; an older one that finishes late is dropped. */
	private renderGen = 0;

	constructor(
		parent: HTMLElement,
		readonly page: number,
		readonly region: Rect,
		at: { left: number; top: number; width: number; opacity: number },
		private readonly host: ClipWindowHost,
	) {
		this.el = parent.createDiv({ cls: "inkwell-clip-window" });
		const header = this.el.createDiv({ cls: "inkwell-clip-header", attr: { title: t("clipDragHint") } });
		header.createSpan({ cls: "inkwell-clip-title", text: t("pageN", { page }) });
		const tools = header.createDiv({ cls: "inkwell-clip-tools" });
		this.button(tools, "zoom-out", t("clipZoomOut"), () => this.zoom(1 / 1.25));
		this.zoomLabel = tools.createSpan({ cls: "inkwell-clip-zoom" });
		this.button(tools, "zoom-in", t("clipZoomIn"), () => this.zoom(1.25));
		this.button(tools, "droplet", t("clipOpacity"), () => this.toggleOpacityRow());
		this.button(tools, "locate-fixed", t("clipLocate"), () => this.host.locate(this.page, this.region));
		this.button(tools, "external-link", t("clipPopOut"), () => this.host.popOut(this));
		// Outside the tools, which fade away while the pointer is elsewhere.
		this.button(header, "x", t("close"), () => this.host.close(this));

		// See-through slider, shown by the droplet button.
		this.opacityRow = this.el.createDiv({ cls: "inkwell-clip-opacity" });
		this.opacityRow.createSpan({ text: t("clipOpacity") });
		const slider = this.opacityRow.createEl("input", { type: "range", attr: { min: "20", max: "100", step: "5" } });
		const value = this.opacityRow.createSpan({ cls: "inkwell-clip-opacity-value" });
		const setOpacity = (v: number, save: boolean) => {
			this.el.style.opacity = String(v);
			slider.value = String(Math.round(v * 100));
			value.setText(`${Math.round(v * 100)}%`);
			if (save) this.host.saveOpacity(v);
		};
		setOpacity(at.opacity, false);
		slider.addEventListener("input", () => setOpacity(Number(slider.value) / 100, false));
		slider.addEventListener("change", () => setOpacity(Number(slider.value) / 100, true));

		this.body = this.el.createDiv({ cls: "inkwell-clip-body" });
		const grip = this.el.createDiv({ cls: "inkwell-panel-grip", attr: { "aria-label": t("resizePanel") } });

		this.width = at.width;
		this.el.style.left = `${at.left}px`;
		this.el.style.top = `${at.top}px`;
		this.applySize();
		this.redraw();

		// In front when touched; moved by the header.
		this.el.addEventListener("pointerdown", () => this.host.focus(this), { capture: true });
		makeDraggable(this.el, {
			handle: (el) => el.closest(".inkwell-clip-header") !== null,
			margin: { top: 8, right: 8, bottom: BOTTOM_ROOM, left: 8 },
			end: () => {},
		});
		this.resizeBy(grip);
		// Ctrl + wheel zooms (and never scrolls the reader underneath).
		this.body.addEventListener(
			"wheel",
			(e) => {
				if (!e.ctrlKey) return;
				e.preventDefault();
				this.zoom(Math.exp(-e.deltaY / 300));
			},
			{ passive: false },
		);
		// Double-click the picture to go to that place in the PDF.
		this.body.addEventListener("dblclick", () => this.host.locate(this.page, this.region));
	}

	destroy(): void {
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		this.renderGen++;
		this.el.remove();
	}

	private toggleOpacityRow(): void {
		this.opacityRow.toggleClass("is-open", !this.opacityRow.hasClass("is-open"));
		this.applySize();
	}

	/** Changes the size by `factor`, keeping the window inside the reader. */
	private zoom(factor: number): void {
		this.width = this.clampWidth(this.width * factor);
		this.applySize();
		this.scheduleRedraw();
	}

	private clampWidth(w: number): number {
		const parent = this.el.offsetParent as HTMLElement | null;
		const maxW = parent ? parent.clientWidth - 16 : Infinity;
		const maxH = parent ? parent.clientHeight - BOTTOM_ROOM - 8 - HEADER_HEIGHT : Infinity;
		const aspect = this.region.h / this.region.w;
		return Math.max(MIN_WIDTH, Math.min(w, maxW, maxH / aspect));
	}

	/** Sets the window to the current width; the height follows the picture's shape. */
	private applySize(): void {
		const h = Math.round((this.width * this.region.h) / this.region.w);
		this.el.style.width = `${Math.round(this.width)}px`;
		this.body.style.height = `${h}px`;
		this.zoomLabel.setText(`${Math.round((this.width / (this.region.w * ACTUAL_SIZE)) * 100)}%`);
		// Keep it inside the reader after growing.
		const parent = this.el.offsetParent as HTMLElement | null;
		if (parent) {
			const left = Math.max(8, Math.min(this.el.offsetLeft, parent.clientWidth - this.el.offsetWidth - 8));
			const top = Math.max(8, Math.min(this.el.offsetTop, parent.clientHeight - this.el.offsetHeight - BOTTOM_ROOM));
			this.el.style.left = `${left}px`;
			this.el.style.top = `${top}px`;
		}
	}

	private scheduleRedraw(): void {
		if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null;
			this.redraw();
		}, 200);
	}

	/** Draws the region at the current size; the old picture stays (stretched) until the new one is ready. */
	private redraw(): void {
		const gen = ++this.renderGen;
		void this.host.render(this.page, this.region, this.width).then((canvas) => {
			if (gen !== this.renderGen || !canvas) {
				if (!canvas && gen === this.renderGen && !this.canvas) {
					this.body.empty();
					this.body.createDiv({ cls: "inkwell-search-preview-failed", text: t("searchPreviewFailed") });
				}
				return;
			}
			canvas.addClass("inkwell-clip-canvas");
			this.body.empty();
			this.body.appendChild(canvas);
			this.canvas = canvas;
		});
	}

	/** Dragging the corner grip zooms: the width follows the pointer, the height keeps the shape. */
	private resizeBy(grip: HTMLElement): void {
		let drag: { id: number; x: number; w: number } | null = null;
		grip.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			drag = { id: e.pointerId, x: e.clientX, w: this.width };
			grip.setPointerCapture(e.pointerId);
			e.preventDefault();
			e.stopPropagation();
		});
		grip.addEventListener("pointermove", (e) => {
			if (!drag || e.pointerId !== drag.id) return;
			this.width = this.clampWidth(drag.w + e.clientX - drag.x);
			this.applySize();
		});
		const end = (e: PointerEvent) => {
			if (!drag || e.pointerId !== drag.id) return;
			drag = null;
			if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
			this.scheduleRedraw();
		};
		grip.addEventListener("pointerup", end);
		grip.addEventListener("pointercancel", end);
	}

	private button(parent: HTMLElement, icon: string, label: string, onClick: () => void): void {
		const b = parent.createEl("button", { cls: "clickable-icon inkwell-clip-button", attr: { "aria-label": label } });
		setIcon(b, icon);
		b.addEventListener("click", (e) => {
			e.stopPropagation();
			onClick();
		});
	}
}
