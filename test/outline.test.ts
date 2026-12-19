import { describe, expect, it } from "vitest";
import { flattenOutline, OutlineNode, sectionOf } from "../src/outline";

const node = (title: string, page: number | null, items: OutlineNode[] = []): OutlineNode => ({ title, page, items });

describe("PDF outline", () => {
	const outline = [
		node("前言", 3),
		node("第 1 章  齿轮传动", 10, [node("1.1 概述", 10), node("1.2  渐开线", 15, [node("1.2.1 模数", 18)])]),
		node("附录（无页码）", null, [node("附录 A", 200)]),
		node("第 2 章 带传动", 40),
	];
	const sections = flattenOutline(outline);

	it("flattens entries in page order, keeping parents before children on one page", () => {
		expect(sections.map((s) => [s.title, s.page, s.depth])).toEqual([
			["前言", 3, 0],
			["第 1 章 齿轮传动", 10, 0],
			["1.1 概述", 10, 1],
			["1.2 渐开线", 15, 1],
			["1.2.1 模数", 18, 2],
			["第 2 章 带传动", 40, 0],
			["附录 A", 200, 1],
		]);
		expect(sections[4].parents).toEqual(["第 1 章 齿轮传动", "1.2 渐开线"]);
		expect(sections[6].parents).toEqual(["附录（无页码）"]);
	});

	it("finds the innermost section a page belongs to", () => {
		const title = (page: number) => sections[sectionOf(sections, page)]?.title ?? null;
		expect(title(1)).toBeNull();
		expect(title(3)).toBe("前言");
		expect(title(10)).toBe("1.1 概述");
		expect(title(17)).toBe("1.2 渐开线");
		expect(title(39)).toBe("1.2.1 模数");
		expect(title(500)).toBe("附录 A");
		expect(sectionOf([], 5)).toBe(-1);
	});

	it("tells sections on the same page apart by height", () => {
		const s = flattenOutline([{ title: "2", page: 1, y: 300, items: [{ title: "2.1", page: 1, y: 360, items: [] }] }, { title: "3", page: 1, y: 600, items: [] }, { title: "1", page: 1, y: 80, items: [] }]);
		expect(s.map((x) => x.title)).toEqual(["1", "2", "2.1", "3"]);
		const at = (page: number, y: number) => s[sectionOf(s, page, y)]?.title ?? null;
		expect(at(1, 20)).toBeNull();
		expect(at(1, 200)).toBe("1");
		expect(at(1, 596)).toBe("3"); // the heading itself
		expect(at(1, 500)).toBe("2.1");
		expect(at(2, 10)).toBe("3");
	});
});
