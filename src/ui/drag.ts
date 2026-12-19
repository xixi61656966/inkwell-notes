/** Dragging a floating panel by its header, kept inside its container. */

export interface DragOptions {
	/** Where a drag may start (inside `target`); buttons, fields and links never start one. */
	handle: (target: Element) => boolean;
	/** Called once a drag ends, with the panel's final left and top (container pixels). */
	end: (left: number, top: number) => void;
	/** Space kept free at the container's edges (pixels). */
	margin?: { top: number; right: number; bottom: number; left: number };
	/**
	 * Keep the panel's current size while dragging. Needed for panels sized by
	 * their top and bottom edges, which would otherwise shrink to their content.
	 */
	keepSize?: boolean;
}

const INTERACTIVE = "button, input, textarea, select, a, [contenteditable], .inkwell-swatch-grid";

/**
 * Lets the user move `target` (absolutely positioned in its offset parent)
 * by dragging a handle. Returns a function that removes the listeners.
 */
export function makeDraggable(target: HTMLElement, options: DragOptions): () => void {
	const m = options.margin ?? { top: 8, right: 8, bottom: 8, left: 8 };
	let drag: { id: number; dx: number; dy: number; moved: boolean } | null = null;

	const clamp = (left: number, top: number): [number, number] => {
		const parent = target.offsetParent as HTMLElement | null;
		if (!parent) return [left, top];
		const maxX = parent.clientWidth - target.offsetWidth - m.right;
		const maxY = parent.clientHeight - target.offsetHeight - m.bottom;
		return [Math.max(m.left, Math.min(left, maxX)), Math.max(m.top, Math.min(top, maxY))];
	};

	const down = (e: PointerEvent) => {
		if (e.button !== 0 || drag) return;
		const el = e.target as Element | null;
		if (!el || el.closest(INTERACTIVE) || !options.handle(el)) return;
		drag = { id: e.pointerId, dx: e.clientX - target.offsetLeft, dy: e.clientY - target.offsetTop, moved: false };
		if (options.keepSize) {
			target.style.width = `${target.offsetWidth}px`;
			target.style.height = `${target.offsetHeight}px`;
		}
		target.setPointerCapture(e.pointerId);
		e.preventDefault();
	};
	const move = (e: PointerEvent) => {
		if (!drag || e.pointerId !== drag.id) return;
		const [left, top] = clamp(e.clientX - drag.dx, e.clientY - drag.dy);
		target.style.left = `${left}px`;
		target.style.top = `${top}px`;
		target.style.right = "auto";
		target.style.bottom = "auto";
		if (!drag.moved) target.addClass("is-dragging");
		drag.moved = true;
	};
	const up = (e: PointerEvent) => {
		if (!drag || e.pointerId !== drag.id) return;
		const moved = drag.moved;
		drag = null;
		target.removeClass("is-dragging");
		if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
		if (moved) options.end(target.offsetLeft, target.offsetTop);
	};

	target.addEventListener("pointerdown", down);
	target.addEventListener("pointermove", move);
	target.addEventListener("pointerup", up);
	target.addEventListener("pointercancel", up);
	return () => {
		target.removeEventListener("pointerdown", down);
		target.removeEventListener("pointermove", move);
		target.removeEventListener("pointerup", up);
		target.removeEventListener("pointercancel", up);
	};
}

export interface ResizeOptions {
	minWidth: number;
	minHeight: number;
	/** Space kept free at the container's right and bottom edges (pixels). */
	margin?: { right: number; bottom: number };
	/** Called once a resize ends, with the panel's final size. */
	end: (width: number, height: number) => void;
}

/**
 * Lets the user resize `target` by dragging `grip` (its bottom-right corner),
 * with a mouse, pen or finger. Returns a function that removes the listeners.
 */
export function makeResizable(target: HTMLElement, grip: HTMLElement, options: ResizeOptions): () => void {
	const m = options.margin ?? { right: 8, bottom: 8 };
	let drag: { id: number; x: number; y: number; w: number; h: number; moved: boolean } | null = null;

	const down = (e: PointerEvent) => {
		if (e.button !== 0 || drag) return;
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, w: target.offsetWidth, h: target.offsetHeight, moved: false };
		grip.setPointerCapture(e.pointerId);
		e.preventDefault();
		e.stopPropagation();
	};
	const move = (e: PointerEvent) => {
		if (!drag || e.pointerId !== drag.id) return;
		const parent = target.offsetParent as HTMLElement | null;
		const maxW = parent ? parent.clientWidth - target.offsetLeft - m.right : Infinity;
		const maxH = parent ? parent.clientHeight - target.offsetTop - m.bottom : Infinity;
		const w = Math.max(options.minWidth, Math.min(drag.w + e.clientX - drag.x, maxW));
		const h = Math.max(options.minHeight, Math.min(drag.h + e.clientY - drag.y, maxH));
		// Fixed from now on: anchored at the top-left, sized by the user.
		target.style.left = `${target.offsetLeft}px`;
		target.style.top = `${target.offsetTop}px`;
		target.style.right = "auto";
		target.style.bottom = "auto";
		target.style.width = `${w}px`;
		target.style.height = `${h}px`;
		drag.moved = true;
	};
	const up = (e: PointerEvent) => {
		if (!drag || e.pointerId !== drag.id) return;
		const moved = drag.moved;
		drag = null;
		if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
		if (moved) options.end(target.offsetWidth, target.offsetHeight);
	};

	grip.addEventListener("pointerdown", down);
	grip.addEventListener("pointermove", move);
	grip.addEventListener("pointerup", up);
	grip.addEventListener("pointercancel", up);
	return () => {
		grip.removeEventListener("pointerdown", down);
		grip.removeEventListener("pointermove", move);
		grip.removeEventListener("pointerup", up);
		grip.removeEventListener("pointercancel", up);
	};
}
