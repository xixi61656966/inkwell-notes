import { describe, expect, it } from "vitest";
import {
	boxForInk,
	hexToRgb,
	pdfBoxOf,
	polygonPath,
	rectCorners,
	smoothPolygonPath,
	strokePath,
	ToPdf,
	uniqueName,
} from "../src/exportGeometry";
import type { Stroke } from "../src/model";

// A US-letter page without rotation: view y down -> PDF y up.
const flip: ToPdf = (x, y) => [x, 792 - y];

describe("paths", () => {
	it("emits polygons in pdf-lib's flipped space", () => {
		// View (10, 20) -> PDF (10, 772) -> path (10, -772).
		expect(polygonPath(rectCorners(10, 20, 30, 40), flip)).toBe("M 10 -772 L 40 -772 L 40 -732 L 10 -732 Z");
		expect(polygonPath([[0, 0]], flip)).toBe("");
	});

	it("smooths closed outlines with quadratic curves", () => {
		const d = smoothPolygonPath([0, 0, 10, 0, 10, 10, 0, 10], flip);
		expect(d.startsWith("M 0 -787")).toBe(true); // midpoint of the last and first corner
		expect(d.match(/ Q /g)).toHaveLength(4);
		expect(d.endsWith(" Z")).toBe(true);
	});

	it("turns a stroke into a filled outline path", () => {
		const s: Stroke = { id: "a", color: "auto", width: 4, points: [100, 100, 0.5, 200, 100, 0.5], createdAt: 1 };
		const d = strokePath(s, flip);
		expect(d.startsWith("M ")).toBe(true);
		// Every y is around 792 - 100 = 692 (+-2 for the half width).
		const ys = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter((_, i) => i % 2 === 1);
		for (const y of ys) expect(Math.abs(-y - 692)).toBeLessThanOrEqual(2.01);
	});
});

describe("helpers", () => {
	it("parses colors, with a dark fallback for auto", () => {
		expect(hexToRgb("#ff8000")).toEqual([1, 128 / 255, 0]);
		expect(hexToRgb("auto")).toEqual([30 / 255, 30 / 255, 30 / 255]);
	});

	it("grows the page only as far as ink outside it requires, within the writable area", () => {
		const area = { x: -300, y: -200, w: 1200, h: 1200 };
		expect(boxForInk(600, 800, { x: 10, y: 10, w: 100, h: 100 }, area)).toBeNull();
		expect(boxForInk(600, 800, null, area)).toBeNull();
		// Ink in the right margin, sticking out past the writable area too.
		expect(boxForInk(600, 800, { x: 500, y: 100, w: 600, h: 50 }, area)).toEqual({ x: 0, y: 0, w: 900, h: 800 });
		// Ink above the page.
		expect(boxForInk(600, 800, { x: 50, y: -120, w: 50, h: 50 }, area)).toEqual({ x: 0, y: -120, w: 600, h: 920 });
	});

	it("maps a view box to a PDF box", () => {
		expect(pdfBoxOf({ x: 0, y: -120, w: 600, h: 920 }, flip)).toEqual({ x: 0, y: -8, w: 600, h: 920 });
	});

	it("finds a free file name", () => {
		const taken = new Set(["a.pdf", "a 2.pdf"]);
		expect(uniqueName("a", "pdf", (n) => taken.has(n))).toBe("a 3.pdf");
		expect(uniqueName("b", "png", () => false)).toBe("b.png");
	});
});
