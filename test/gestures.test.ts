import { describe, expect, it } from "vitest";
import { MultiTapDetector, TAP_MAX_MS } from "../src/gestures";

describe("MultiTapDetector", () => {
	it("reports undo for a quick two-finger tap and redo for three", () => {
		const d = new MultiTapDetector();
		d.down(1, 100, 100, 0);
		d.down(2, 160, 100, 20);
		expect(d.up(1, 120)).toBeNull(); // one finger still down
		expect(d.up(2, 140)).toBe("undo");

		d.down(1, 100, 100, 1000);
		d.down(2, 150, 100, 1010);
		d.down(3, 200, 100, 1020);
		d.up(3, 1100);
		d.up(2, 1110);
		expect(d.up(1, 1120)).toBe("redo");
	});

	it("ignores one finger, slow taps and fingers that move", () => {
		const d = new MultiTapDetector();
		d.down(1, 0, 0, 0);
		expect(d.up(1, 50)).toBeNull();

		d.down(1, 0, 0, 100);
		d.down(2, 50, 0, 110);
		d.up(1, 100 + TAP_MAX_MS + 50);
		expect(d.up(2, 100 + TAP_MAX_MS + 60)).toBeNull();

		d.down(1, 0, 0, 1000);
		d.down(2, 50, 0, 1010);
		d.move(1, 40, 0); // a two-finger scroll or pinch
		d.up(1, 1100);
		expect(d.up(2, 1110)).toBeNull();
	});

	it("drops the gesture when a finger is cancelled, and starts fresh next time", () => {
		const d = new MultiTapDetector();
		d.down(1, 0, 0, 0);
		d.down(2, 50, 0, 10);
		expect(d.multiple).toBe(true);
		d.cancel(1);
		expect(d.up(2, 100)).toBeNull();
		d.down(5, 0, 0, 500);
		d.down(6, 40, 0, 510);
		d.up(5, 600);
		expect(d.up(6, 610)).toBe("undo");
	});
});
