/**
 * Decides what each pointer does, based on the Pointer Events `pointerType`.
 *
 * - "pen-only" (default): stylus and mouse draw; finger touches scroll the note.
 * - "all": every pointer draws (useful for devices without a stylus).
 *
 * While a pen is down, and for a short time after it lifts, touches are ignored
 * so the palm resting on the screen does not scroll or draw.
 */

export type InputMode = "pen-only" | "all";
export type PointerAction = "draw" | "erase" | "scroll" | "ignore";

export interface PointerInfo {
	pointerType: string;
	/** Pointer Events `button` (5 = pen eraser). */
	button: number;
	/** Pointer Events `buttons` bitmask (32 = pen eraser). */
	buttons: number;
	timeStamp: number;
}

export const PALM_GRACE_MS = 500;

export function isPenEraser(info: Pick<PointerInfo, "pointerType" | "button" | "buttons">): boolean {
	return info.pointerType === "pen" && (info.button === 5 || (info.buttons & 32) !== 0);
}

export class InputRouter {
	private penDown = 0;
	private lastPenUp = -Infinity;

	constructor(public mode: InputMode) {}

	/** Classifies a pointerdown. `tool` is the tool picked in the toolbar. */
	onDown(info: PointerInfo, tool: "pen" | "eraser"): PointerAction {
		const type = info.pointerType;
		if (type === "pen") {
			this.penDown++;
			return isPenEraser(info) || tool === "eraser" ? "erase" : "draw";
		}
		if (type === "touch") {
			if (this.penDown > 0 || info.timeStamp - this.lastPenUp < PALM_GRACE_MS) return "ignore";
			if (this.mode === "pen-only") return "scroll";
			return tool === "eraser" ? "erase" : "draw";
		}
		// "mouse" and unknown types: only the primary button draws.
		if (info.button !== 0) return "ignore";
		return tool === "eraser" ? "erase" : "draw";
	}

	/** Call on pointerup / pointercancel for every pointer that went through onDown. */
	onUp(info: Pick<PointerInfo, "pointerType" | "timeStamp">): void {
		if (info.pointerType === "pen") {
			this.penDown = Math.max(0, this.penDown - 1);
			this.lastPenUp = info.timeStamp;
		}
	}
}
