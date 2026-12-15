import { describe, expect, it } from "vitest";
import { InputRouter, isPenEraser, PALM_GRACE_MS } from "../src/input";

const pen = (t = 0, extra: Partial<{ button: number; buttons: number }> = {}) => ({
	pointerType: "pen",
	button: 0,
	buttons: 1,
	timeStamp: t,
	...extra,
});
const touch = (t = 0) => ({ pointerType: "touch", button: 0, buttons: 1, timeStamp: t });
const mouse = (button = 0) => ({ pointerType: "mouse", button, buttons: 1, timeStamp: 0 });

describe("InputRouter in pen-only mode", () => {
	it("pen draws, finger scrolls, mouse draws", () => {
		const r = new InputRouter("pen-only");
		expect(r.onDown(touch(), "pen")).toBe("scroll");
		const p = pen(1000);
		expect(r.onDown(p, "pen")).toBe("draw");
		r.onUp(p);
		expect(r.onDown(mouse(), "pen")).toBe("draw");
	});

	it("the selected eraser tool applies to pen and mouse, not to scrolling", () => {
		const r = new InputRouter("pen-only");
		expect(r.onDown(pen(), "eraser")).toBe("erase");
		r.onUp(pen());
		expect(r.onDown(mouse(), "eraser")).toBe("erase");
		expect(r.onDown(touch(10_000), "eraser")).toBe("scroll");
	});

	it("the pen's eraser end or button erases even with the pen tool", () => {
		const r = new InputRouter("pen-only");
		expect(r.onDown(pen(0, { button: 5 }), "pen")).toBe("erase");
		expect(r.onDown(pen(0, { buttons: 32 }), "pen")).toBe("erase");
	});

	it("rejects the palm while the pen is down and shortly after", () => {
		const r = new InputRouter("pen-only");
		r.onDown(pen(1000), "pen");
		expect(r.onDown(touch(1100), "pen")).toBe("ignore");
		r.onUp(pen(1200));
		expect(r.onDown(touch(1200 + PALM_GRACE_MS - 1), "pen")).toBe("ignore");
		expect(r.onDown(touch(1200 + PALM_GRACE_MS + 1), "pen")).toBe("scroll");
	});

	it("non-primary mouse buttons do nothing", () => {
		const r = new InputRouter("pen-only");
		expect(r.onDown(mouse(2), "pen")).toBe("ignore");
	});
});

describe("InputRouter in all mode", () => {
	it("fingers draw and erase", () => {
		const r = new InputRouter("all");
		expect(r.onDown(touch(), "pen")).toBe("draw");
		expect(r.onDown(touch(), "eraser")).toBe("erase");
	});

	it("still rejects the palm while a pen writes", () => {
		const r = new InputRouter("all");
		r.onDown(pen(0), "pen");
		expect(r.onDown(touch(10), "pen")).toBe("ignore");
	});
});

describe("isPenEraser", () => {
	it("only applies to pens", () => {
		expect(isPenEraser({ pointerType: "mouse", button: 5, buttons: 32 })).toBe(false);
		expect(isPenEraser({ pointerType: "pen", button: 0, buttons: 1 })).toBe(false);
	});
});
