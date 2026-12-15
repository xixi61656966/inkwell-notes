import { describe, expect, it } from "vitest";
import { blockText, joinVaultPath, newCanvasFileName, parseBlock } from "../src/codeblock";

describe("parseBlock", () => {
	it("reads the file line", () => {
		expect(parseBlock("file: Inkwell/a.json")).toEqual({ file: "Inkwell/a.json" });
		expect(parseBlock("\n  file :  My Notes/ink 1.json  \r\n")).toEqual({ file: "My Notes/ink 1.json" });
	});

	it("strips matching quotes", () => {
		expect(parseBlock('file: "a b.json"')).toEqual({ file: "a b.json" });
		expect(parseBlock("file: 'x.json'")).toEqual({ file: "x.json" });
	});

	it("returns null when there is no file line", () => {
		expect(parseBlock("")).toEqual({ file: null });
		expect(parseBlock("hello")).toEqual({ file: null });
	});

	it("round-trips with blockText", () => {
		const text = blockText("Inkwell/x.json");
		const body = text.split("\n").slice(1, -2).join("\n");
		expect(text.startsWith("```inkwell\n")).toBe(true);
		expect(parseBlock(body)).toEqual({ file: "Inkwell/x.json" });
	});
});

describe("file names and paths", () => {
	it("builds a sortable, timestamped file name", () => {
		const name = newCanvasFileName(new Date(2026, 11, 14, 9, 5, 7), () => 0);
		expect(name).toBe("ink-20261214-090507-0000.json");
	});

	it("joins folders without stray slashes", () => {
		expect(joinVaultPath("Inkwell", "a.json")).toBe("Inkwell/a.json");
		expect(joinVaultPath("/Ink//sub/", "a.json")).toBe("Ink/sub/a.json");
		expect(joinVaultPath("Ink\\sub", "a.json")).toBe("Ink/sub/a.json");
		expect(joinVaultPath("", "a.json")).toBe("a.json");
		expect(joinVaultPath("./", "a.json")).toBe("a.json");
	});
});
