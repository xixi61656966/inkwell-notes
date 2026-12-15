import { describe, expect, it } from "vitest";
import { DEFAULT_PAPER, isPaper, luminance, Paper, paperGuides, paperIsDark } from "../src/paper";

const p = (kind: Paper["kind"], extra: Partial<Paper> = {}): Paper => ({ ...DEFAULT_PAPER, kind, ...extra });

describe("paperGuides", () => {
	it("draws nothing on blank paper", () => {
		expect(paperGuides(p("blank"), 1000, 600)).toEqual({ lines: [], strong: [], dots: [] });
	});

	it("draws horizontal rules for lined paper, leaving a top margin", () => {
		const g = paperGuides(p("lined", { spacing: 100 }), 1000, 500);
		// y = 200, 300, 400
		expect(g.lines).toEqual([0, 200, 1000, 200, 0, 300, 1000, 300, 0, 400, 1000, 400]);
	});

	it("draws both directions for a grid and a lattice of dots", () => {
		const grid = paperGuides(p("grid", { spacing: 250 }), 1000, 500);
		expect(grid.lines.length / 4).toBe(1 + 3); // one row (y=250), three columns
		const dots = paperGuides(p("dots", { spacing: 250 }), 1000, 500);
		expect(dots.dots.length / 2).toBe(3); // x = 250, 500, 750 at y = 250
	});

	it("lays out Cornell notes: title band, cue column and summary", () => {
		const g = paperGuides(p("cornell", { spacing: 40 }), 1000, 1000);
		expect(g.strong).toEqual([0, 80, 1000, 80, 280, 80, 280, 760, 0, 760, 1000, 760]);
		// Note lines start at the cue column.
		expect(g.lines[0]).toBe(280);
	});
});

describe("paper helpers", () => {
	it("validates stored paper", () => {
		expect(isPaper(DEFAULT_PAPER)).toBe(true);
		expect(isPaper({ ...DEFAULT_PAPER, kind: "wavy" })).toBe(false);
		expect(isPaper({ ...DEFAULT_PAPER, color: "red" })).toBe(false);
		expect(isPaper({ ...DEFAULT_PAPER, spacing: 2 })).toBe(false);
		expect(isPaper(null)).toBe(false);
	});

	it("tells dark paper from light", () => {
		expect(luminance("#ffffff")).toBeCloseTo(1);
		expect(luminance("#000000")).toBe(0);
		expect(paperIsDark(p("blank", { color: "#1f2125" }))).toBe(true);
		expect(paperIsDark(p("blank", { color: "#fbf6e9" }))).toBe(false);
		expect(paperIsDark(p("blank"))).toBeNull();
	});
});
