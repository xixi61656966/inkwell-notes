/**
 * Multi-finger taps: two fingers tapped together = undo, three = redo.
 * Pure state machine fed with touch pointer events; unit tested.
 */

export type TapGesture = "undo" | "redo";

/** Fingers may wander this far (CSS px) and still count as a tap. */
export const TAP_SLOP = 14;
/** From the first finger down to the last finger up. */
export const TAP_MAX_MS = 350;

interface Finger {
	x: number;
	y: number;
}

export class MultiTapDetector {
	private readonly fingers = new Map<number, Finger>();
	private start = 0;
	private max = 0;
	private valid = true;

	/** A finger touched the screen. */
	down(id: number, x: number, y: number, t: number): void {
		if (this.fingers.size === 0) {
			this.start = t;
			this.max = 0;
			this.valid = true;
		}
		this.fingers.set(id, { x, y });
		this.max = Math.max(this.max, this.fingers.size);
	}

	move(id: number, x: number, y: number): void {
		const f = this.fingers.get(id);
		if (f && Math.hypot(x - f.x, y - f.y) > TAP_SLOP) this.valid = false;
	}

	/** A finger lifted; returns the gesture when the last finger of a tap lifts. */
	up(id: number, t: number): TapGesture | null {
		if (!this.fingers.delete(id) || this.fingers.size > 0) return null;
		if (!this.valid || t - this.start > TAP_MAX_MS) return null;
		if (this.max === 2) return "undo";
		if (this.max === 3) return "redo";
		return null;
	}

	/** The system took a finger over (scrolling, palm): no gesture this time. */
	cancel(id: number): void {
		this.valid = false;
		this.fingers.delete(id);
	}

	/** Whether more than one finger is down right now. */
	get multiple(): boolean {
		return this.fingers.size > 1;
	}
}
