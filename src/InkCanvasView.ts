import { App, MarkdownRenderChild, Notice, setIcon } from "obsidian";
import { contentBottom, normalizePressure, strokesHitAlong, widthAtPressure } from "./geometry";
import { addStrokes, eraseStrokes, History } from "./history";
import { InputRouter, PointerAction } from "./input";
import {
	clampHeight,
	createDoc,
	InkDoc,
	InkFormatError,
	LOGICAL_WIDTH,
	mergeDocs,
	newStrokeId,
	roundPoints,
	sameContent,
	Stroke,
} from "./model";
import type { InkwellSettings } from "./settings";
import type { InkStore } from "./store";

export interface CanvasHost {
	app: App;
	settings: InkwellSettings;
	store: InkStore;
	attachView(view: InkCanvasView): void;
	detachView(view: InkCanvasView): void;
}

const SAVE_DELAY_MS = 800;
const EXTEND_BY = 300;
const PALETTE = ["auto", "#e03131", "#1971c2", "#2f9e44"];

interface ActivePointer {
	action: PointerAction;
	lastX: number;
	lastY: number;
	lastClientY: number;
	scroller: HTMLElement | null;
}

type Tool = "pen" | "eraser";

/** One handwriting canvas rendered inside a Markdown code block. */
export class InkCanvasView extends MarkdownRenderChild {
	private doc: InkDoc;
	private loaded = false;
	private dirty = false;
	private saving = false;
	private saveTimer: number | null = null;
	private blockedByError = false;

	private readonly history = new History();
	private readonly router: InputRouter;
	private tool: Tool = "pen";
	private color = PALETTE[0];

	private readonly active = new Map<number, ActivePointer>();
	private drawing: { pointerId: number; stroke: Stroke } | null = null;
	private erased: Stroke[] = [];

	private rootEl!: HTMLElement;
	private surfaceEl!: HTMLElement;
	private canvas!: HTMLCanvasElement;
	private ctx!: CanvasRenderingContext2D;
	private statusEl!: HTMLElement;
	private buttons: Record<string, HTMLButtonElement> = {};
	private scale = 1;
	private dpr = 1;

	constructor(
		containerEl: HTMLElement,
		private readonly host: CanvasHost,
		readonly path: string,
	) {
		super(containerEl);
		this.doc = createDoc(host.settings.defaultHeight);
		this.router = new InputRouter(host.settings.inputMode);
	}

	onload(): void {
		this.buildDom();
		this.host.attachView(this);
		void this.initialLoad();
	}

	onunload(): void {
		this.host.detachView(this);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		if (this.dirty) void this.save();
	}

	// ----- DOM -----

	private buildDom(): void {
		const root = this.containerEl.createDiv({ cls: "inkwell is-loading" });
		this.rootEl = root;
		const toolbar = root.createDiv({ cls: "inkwell-toolbar" });

		this.buttons.pen = this.makeButton(toolbar, "pencil", "Pen", () => this.setTool("pen"));
		this.buttons.eraser = this.makeButton(toolbar, "eraser", "Eraser", () => this.setTool("eraser"));
		const swatches = toolbar.createDiv({ cls: "inkwell-swatches" });
		for (const c of PALETTE) {
			const b = swatches.createEl("button", {
				cls: "inkwell-swatch",
				attr: { "aria-label": c === "auto" ? "Theme color" : c, "data-color": c },
			});
			if (c !== "auto") b.style.setProperty("--inkwell-swatch", c);
			this.registerDomEvent(b, "click", () => {
				this.color = c;
				this.setTool("pen");
			});
			this.buttons[`color:${c}`] = b;
		}
		toolbar.createDiv({ cls: "inkwell-spacer" });
		this.buttons.undo = this.makeButton(toolbar, "undo-2", "Undo", () => this.undo());
		this.buttons.redo = this.makeButton(toolbar, "redo-2", "Redo", () => this.redo());

		this.surfaceEl = root.createDiv({ cls: "inkwell-surface" });
		this.canvas = this.surfaceEl.createEl("canvas", { cls: "inkwell-canvas" });
		const ctx = this.canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas 2D context is not available");
		this.ctx = ctx;

		const footer = root.createDiv({ cls: "inkwell-footer" });
		this.statusEl = footer.createSpan({ cls: "inkwell-status" });
		this.makeButton(footer, "arrow-down-to-line", "Extend canvas", () => this.extend());

		// Keep the editor from treating taps on the canvas as clicks into the code block.
		for (const type of ["mousedown", "click", "dblclick"] as const) {
			this.registerDomEvent(root, type, (e) => e.stopPropagation());
		}
		for (const type of ["touchstart", "touchmove"] as const) {
			this.registerDomEvent(this.canvas, type, (e) => e.stopPropagation(), { passive: true });
		}
		this.registerDomEvent(this.canvas, "contextmenu", (e) => e.preventDefault());
		this.registerDomEvent(this.canvas, "pointerdown", (e) => this.onPointerDown(e));
		this.registerDomEvent(this.canvas, "pointermove", (e) => this.onPointerMove(e));
		this.registerDomEvent(this.canvas, "pointerup", (e) => this.onPointerEnd(e));
		this.registerDomEvent(this.canvas, "pointercancel", (e) => this.onPointerEnd(e));

		const ro = new ResizeObserver(() => this.resize());
		ro.observe(this.surfaceEl);
		this.register(() => ro.disconnect());
		this.registerEvent(this.host.app.workspace.on("css-change", () => this.redraw()));

		this.updateToolbar();
	}

	private makeButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "inkwell-button clickable-icon", attr: { "aria-label": label } });
		setIcon(b, icon);
		this.registerDomEvent(b, "click", (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	private updateToolbar(): void {
		this.buttons.pen?.toggleClass("is-active", this.tool === "pen");
		this.buttons.eraser?.toggleClass("is-active", this.tool === "eraser");
		for (const c of PALETTE) this.buttons[`color:${c}`]?.toggleClass("is-active", this.color === c);
		if (this.buttons.undo) this.buttons.undo.disabled = !this.history.canUndo();
		if (this.buttons.redo) this.buttons.redo.disabled = !this.history.canRedo();
	}

	private setStatus(text: string, isError = false): void {
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-error", isError);
	}

	private setTool(tool: Tool): void {
		this.tool = tool;
		this.updateToolbar();
	}

	// ----- Loading and saving -----

	private async initialLoad(): Promise<void> {
		try {
			const disk = await this.host.store.load(this.path);
			if (disk) this.doc = disk;
			else this.setStatus(`New canvas — ${this.path} will be created when you write.`);
			this.loaded = true;
			this.rootEl.removeClass("is-loading");
		} catch (e) {
			this.showLoadError(e);
		}
		this.resize();
	}

	private showLoadError(e: unknown): void {
		this.blockedByError = true;
		this.rootEl.addClass("is-error");
		const reason = e instanceof Error ? e.message : String(e);
		this.setStatus(`Cannot read ${this.path}: ${reason}. The file was not changed.`, true);
	}

	/** Called by the plugin when the file changed on disk (sync, another pane, or our own save). */
	async onExternalChange(): Promise<void> {
		if (!this.loaded) {
			if (this.blockedByError) {
				// The file may have been repaired; try again.
				this.blockedByError = false;
				this.rootEl.removeClass("is-error");
				this.setStatus("");
				await this.initialLoad();
			}
			return;
		}
		let disk: InkDoc | null;
		try {
			disk = await this.host.store.load(this.path);
		} catch {
			return; // Possibly a partial sync; the next save reports it if it persists.
		}
		if (!disk) return;
		if (this.blockedByError) {
			// A save was refused because the file was unreadable; it is readable again.
			this.blockedByError = false;
			this.setStatus("");
		}
		const merged = mergeDocs(this.doc, disk);
		// The incoming file lacks some of our ink (e.g. a sync tool replaced it with
		// another device's copy): write the merged result back.
		if (!sameContent(merged, disk)) this.markDirty();
		if (sameContent(merged, this.doc)) return;
		const heightChanged = merged.height !== this.doc.height;
		this.doc = merged;
		if (heightChanged) this.resize();
		else this.redraw();
	}

	private markDirty(): void {
		this.dirty = true;
		this.updateToolbar();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.save();
		}, SAVE_DELAY_MS);
	}

	private async save(): Promise<void> {
		if (this.saving || !this.dirty || this.blockedByError) return;
		this.saving = true;
		this.dirty = false;
		let failed = false;
		const snapshot = this.doc;
		try {
			const merged = await this.host.store.save(this.path, snapshot);
			const next = mergeDocs(this.doc, merged);
			if (!sameContent(next, this.doc)) {
				const heightChanged = next.height !== this.doc.height;
				this.doc = next;
				if (heightChanged) this.resize();
				else this.redraw();
			}
			this.setStatus("");
		} catch (e) {
			this.dirty = true;
			failed = true;
			if (e instanceof InkFormatError) {
				this.blockedByError = true;
				try {
					const copy = await this.host.store.writeRecovery(this.path, this.doc);
					new Notice(`Inkwell: ${this.path} is unreadable, so it was left untouched. Your ink was saved to ${copy}.`);
					this.setStatus(`File unreadable; ink saved to ${copy}`, true);
				} catch (e2) {
					new Notice(`Inkwell: could not save ink: ${(e2 as Error).message}`);
				}
			} else {
				new Notice(`Inkwell: could not save ${this.path}: ${(e as Error).message}`);
				this.setStatus("Not saved — will retry on next change", true);
			}
		} finally {
			this.saving = false;
		}
		// Edits made while this save was running still need saving.
		if (this.dirty && !failed && this.saveTimer === null) this.markDirty();
	}

	// ----- Editing -----

	private commit(next: InkDoc): void {
		this.doc = next;
		this.markDirty();
	}

	private undo(): void {
		const next = this.history.undo(this.doc);
		if (!next) return;
		this.commit(next);
		this.redraw();
	}

	private redo(): void {
		const next = this.history.redo(this.doc);
		if (!next) return;
		this.commit(next);
		this.redraw();
	}

	private extend(): void {
		if (!this.loaded) return;
		const minimum = contentBottom(this.doc.strokes);
		this.commit({ ...this.doc, height: clampHeight(Math.max(this.doc.height, minimum) + EXTEND_BY) });
		this.resize();
	}

	// ----- Pointer input -----

	private toLogical(e: PointerEvent): { x: number; y: number } {
		const rect = this.canvas.getBoundingClientRect();
		const s = rect.width > 0 ? LOGICAL_WIDTH / rect.width : 1;
		return { x: (e.clientX - rect.left) * s, y: (e.clientY - rect.top) * s };
	}

	private onPointerDown(e: PointerEvent): void {
		if (!this.loaded || this.blockedByError) return;
		this.router.mode = this.host.settings.inputMode;
		let action = this.router.onDown(
			{ pointerType: e.pointerType, button: e.button, buttons: e.buttons, timeStamp: e.timeStamp },
			this.tool,
		);
		// Only one pointer draws or erases at a time.
		if ((action === "draw" || action === "erase") && (this.drawing || this.erasing())) action = "ignore";

		const { x, y } = this.toLogical(e);
		this.active.set(e.pointerId, {
			action,
			lastX: x,
			lastY: y,
			lastClientY: e.clientY,
			scroller: action === "scroll" ? findScroller(this.rootEl) : null,
		});
		e.preventDefault();
		if (action === "ignore") return;
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			// Not fatal: capture can fail for synthetic events.
		}

		if (action === "draw") {
			const p = normalizePressure(e.pointerType, e.pressure);
			this.drawing = {
				pointerId: e.pointerId,
				stroke: {
					id: newStrokeId(),
					color: this.color,
					width: this.host.settings.penWidth,
					points: [x, y, p],
					createdAt: Date.now(),
				},
			};
			this.drawDot(this.drawing.stroke);
		} else if (action === "erase") {
			this.erased = [];
			this.eraseAlong(x, y, x, y);
		}
	}

	private erasing(): boolean {
		for (const a of this.active.values()) if (a.action === "erase") return true;
		return false;
	}

	private onPointerMove(e: PointerEvent): void {
		const a = this.active.get(e.pointerId);
		if (!a) return;
		e.preventDefault();
		if (a.action === "scroll") {
			if (a.scroller) a.scroller.scrollTop -= e.clientY - a.lastClientY;
			a.lastClientY = e.clientY;
			return;
		}
		if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
			for (const ev of events.length ? events : [e]) {
				const { x, y } = this.toLogical(ev);
				if (Math.hypot(x - a.lastX, y - a.lastY) < 0.3) continue;
				const p = normalizePressure(e.pointerType, ev.pressure);
				this.drawing.stroke.points.push(x, y, p);
				this.drawLastSegment(this.drawing.stroke);
				a.lastX = x;
				a.lastY = y;
			}
			return;
		}
		if (a.action === "erase") {
			const { x, y } = this.toLogical(e);
			this.eraseAlong(a.lastX, a.lastY, x, y);
			a.lastX = x;
			a.lastY = y;
		}
	}

	private onPointerEnd(e: PointerEvent): void {
		const a = this.active.get(e.pointerId);
		this.router.onUp({ pointerType: e.pointerType, timeStamp: e.timeStamp });
		if (!a) return;
		this.active.delete(e.pointerId);
		if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

		if (a.action === "draw" && this.drawing?.pointerId === e.pointerId) {
			const stroke = { ...this.drawing.stroke, points: roundPoints(this.drawing.stroke.points) };
			this.drawing = null;
			const r = addStrokes(this.doc, [stroke]);
			this.history.record({ kind: "add", strokes: r.added });
			this.commit(r.doc);
			this.redraw();
		} else if (a.action === "erase") {
			if (this.erased.length) {
				this.history.record({ kind: "erase", strokes: this.erased });
				this.erased = [];
				this.markDirty();
			}
		}
	}

	private eraseAlong(x0: number, y0: number, x1: number, y1: number): void {
		const ids = strokesHitAlong(this.doc.strokes, x0, y0, x1, y1, this.host.settings.eraserRadius);
		if (ids.length === 0) return;
		const hit = new Set(ids);
		this.erased.push(...this.doc.strokes.filter((s) => hit.has(s.id)));
		this.doc = eraseStrokes(this.doc, ids);
		this.redraw();
	}

	// ----- Rendering -----

	private resize(): void {
		const cssWidth = this.surfaceEl.clientWidth;
		if (cssWidth <= 0) return;
		this.scale = cssWidth / LOGICAL_WIDTH;
		this.dpr = window.devicePixelRatio || 1;
		const cssHeight = this.doc.height * this.scale;
		this.canvas.style.height = `${cssHeight}px`;
		const w = Math.round(cssWidth * this.dpr);
		const h = Math.round(cssHeight * this.dpr);
		if (this.canvas.width !== w) this.canvas.width = w;
		if (this.canvas.height !== h) this.canvas.height = h;
		this.redraw();
	}

	private themeColor(): string {
		const v = getComputedStyle(this.rootEl).getPropertyValue("--text-normal").trim();
		return v || "#222";
	}

	private applyTransform(): void {
		const k = this.dpr * this.scale;
		this.ctx.setTransform(k, 0, 0, k, 0, 0);
		this.ctx.lineCap = "round";
		this.ctx.lineJoin = "round";
	}

	private redraw(): void {
		if (!this.ctx) return;
		const ctx = this.ctx;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		this.applyTransform();
		const auto = this.themeColor();
		for (const s of this.doc.strokes) this.drawStroke(s, auto);
		if (this.drawing) this.drawStroke(this.drawing.stroke, auto);
	}

	private drawStroke(s: Stroke, auto: string): void {
		const ctx = this.ctx;
		const p = s.points;
		const color = s.color === "auto" ? auto : s.color;
		if (p.length === 3) {
			this.fillDot(p[0], p[1], widthAtPressure(s.width, p[2]) / 2, color);
			return;
		}
		ctx.strokeStyle = color;
		for (let i = 0; i + 5 < p.length; i += 3) {
			ctx.lineWidth = widthAtPressure(s.width, (p[i + 2] + p[i + 5]) / 2);
			ctx.beginPath();
			ctx.moveTo(p[i], p[i + 1]);
			ctx.lineTo(p[i + 3], p[i + 4]);
			ctx.stroke();
		}
	}

	private drawDot(s: Stroke): void {
		this.applyTransform();
		const color = s.color === "auto" ? this.themeColor() : s.color;
		this.fillDot(s.points[0], s.points[1], widthAtPressure(s.width, s.points[2]) / 2, color);
	}

	private drawLastSegment(s: Stroke): void {
		const p = s.points;
		const i = p.length - 6;
		if (i < 0) return;
		this.applyTransform();
		const ctx = this.ctx;
		ctx.strokeStyle = s.color === "auto" ? this.themeColor() : s.color;
		ctx.lineWidth = widthAtPressure(s.width, (p[i + 2] + p[i + 5]) / 2);
		ctx.beginPath();
		ctx.moveTo(p[i], p[i + 1]);
		ctx.lineTo(p[i + 3], p[i + 4]);
		ctx.stroke();
	}

	private fillDot(x: number, y: number, r: number, color: string): void {
		const ctx = this.ctx;
		ctx.fillStyle = color;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fill();
	}
}

/** Nearest ancestor that scrolls vertically (the note's scroll container). */
function findScroller(el: HTMLElement): HTMLElement | null {
	let node: HTMLElement | null = el.parentElement;
	while (node) {
		const style = getComputedStyle(node);
		if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
			return node;
		}
		node = node.parentElement;
	}
	return null;
}
