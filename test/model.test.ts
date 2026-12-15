import { describe, expect, it } from "vitest";
import {
	clampHeight,
	createDoc,
	InkDoc,
	InkFormatError,
	MAX_HEIGHT,
	mergeDocs,
	MIN_HEIGHT,
	newStrokeId,
	parseDoc,
	roundPoints,
	sameContent,
	serializeDoc,
	Stroke,
	withHeight,
} from "../src/model";

function stroke(id: string, createdAt = 1, points = [0, 0, 0.5, 10, 10, 0.5]): Stroke {
	return { id, color: "auto", width: 3, points, createdAt };
}

function doc(strokes: Stroke[], deleted: string[] = [], height = 600): InkDoc {
	return { ...createDoc(height), strokes, deleted };
}

describe("serialize / parse", () => {
	it("round-trips a document", () => {
		const d = doc([stroke("a", 1), stroke("b", 2)], ["x"], 800);
		const text = serializeDoc(d);
		expect(() => JSON.parse(text)).not.toThrow();
		expect(parseDoc(text)).toEqual(d);
	});

	it("round-trips an empty document", () => {
		const d = createDoc(400);
		expect(parseDoc(serializeDoc(d))).toEqual(d);
	});

	it("writes one stroke per line", () => {
		const text = serializeDoc(doc([stroke("a", 1), stroke("b", 2)]));
		const strokeLines = text.split("\n").filter((l) => l.includes('"id"'));
		expect(strokeLines).toHaveLength(2);
	});

	it("rejects empty, non-JSON and foreign files", () => {
		expect(() => parseDoc("")).toThrow(InkFormatError);
		expect(() => parseDoc("{not json")).toThrow(InkFormatError);
		expect(() => parseDoc('{"strokes": []}')).toThrow(InkFormatError);
		expect(() => parseDoc("[1,2]")).toThrow(InkFormatError);
	});

	it("rejects files from a newer format version", () => {
		const text = JSON.stringify({ ...createDoc(600), version: 99 });
		expect(() => parseDoc(text)).toThrow(/version/);
	});

	it("drops malformed strokes but keeps valid ones", () => {
		const text = JSON.stringify({
			...createDoc(600),
			strokes: [stroke("ok"), { id: "bad", points: [1, 2] }, null, { ...stroke("nan"), points: [1, 2] }],
		});
		expect(parseDoc(text).strokes.map((s) => s.id)).toEqual(["ok"]);
	});

	it("keeps highlighter opacity and rejects out-of-range opacity", () => {
		const hl = { ...stroke("hl"), opacity: 0.35 };
		const bad = { ...stroke("bad"), opacity: 3 };
		const text = JSON.stringify({ ...createDoc(600), strokes: [hl, bad] });
		const parsed = parseDoc(text);
		expect(parsed.strokes).toEqual([hl]);
		expect(parseDoc(serializeDoc(parsed)).strokes[0].opacity).toBe(0.35);
	});

	it("hides strokes that are tombstoned in the same file", () => {
		const text = serializeDoc({ ...doc([stroke("a"), stroke("b")]), deleted: ["a"] });
		expect(parseDoc(text).strokes.map((s) => s.id)).toEqual(["b"]);
	});
});

describe("mergeDocs", () => {
	const a = doc([stroke("s1", 1), stroke("s2", 2)], [], 600);
	const b = doc([stroke("s1", 1), stroke("s3", 3)], ["s2"], 900);
	const c = doc([stroke("s4", 0)], ["zz"], 700);

	it("unions strokes and applies tombstones from either side", () => {
		const m = mergeDocs(a, b);
		expect(m.strokes.map((s) => s.id)).toEqual(["s1", "s3"]);
		expect(m.deleted).toEqual(["s2"]);
		expect(m.height).toBe(900);
	});

	it("is commutative", () => {
		expect(mergeDocs(a, b)).toEqual(mergeDocs(b, a));
	});

	it("is associative", () => {
		expect(mergeDocs(mergeDocs(a, b), c)).toEqual(mergeDocs(a, mergeDocs(b, c)));
	});

	it("is idempotent", () => {
		const m = mergeDocs(a, b);
		expect(mergeDocs(m, m)).toEqual(m);
		expect(mergeDocs(m, a)).toEqual(m);
	});

	it("orders strokes by creation time, then id", () => {
		const m = mergeDocs(doc([stroke("b", 5), stroke("a", 5)]), doc([stroke("c", 1)]));
		expect(m.strokes.map((s) => s.id)).toEqual(["c", "a", "b"]);
	});

	it("keeps a deterministic copy when the same id has different data", () => {
		const x = doc([{ ...stroke("dup"), color: "#111111" }]);
		const y = doc([{ ...stroke("dup"), color: "#222222" }]);
		expect(mergeDocs(x, y)).toEqual(mergeDocs(y, x));
		expect(mergeDocs(x, y).strokes).toHaveLength(1);
	});

	it("takes the most recently changed height, so canvases can shrink", () => {
		const tall = withHeight(doc([]), 1500, 1000);
		const shrunk = withHeight(tall, 700, 2000);
		expect(mergeDocs(tall, shrunk).height).toBe(700);
		expect(mergeDocs(shrunk, tall).height).toBe(700);
		// An old file that never recorded a height change loses to any change.
		expect(mergeDocs(doc([], [], 1800), shrunk).height).toBe(700);
	});

	it("stamps every height change later than the previous one", () => {
		const a = withHeight(doc([]), 800, 5000);
		const b = withHeight(a, 900, 10); // device clock behind
		expect(b.heightChangedAt).toBeGreaterThan(a.heightChangedAt);
		expect(mergeDocs(a, b).height).toBe(900);
	});

	it("round-trips heightChangedAt and reads old files without it", () => {
		const d = withHeight(doc([stroke("a")]), 1234, 42);
		expect(parseDoc(serializeDoc(d))).toEqual(d);
		const old = JSON.stringify({ format: "inkwell", version: 1, width: 1000, height: 800, strokes: [], deleted: [] });
		expect(parseDoc(old).heightChangedAt).toBe(0);
	});

	it("keeps paper, merging the latest change, and reads files without it", () => {
		const lined = { kind: "lined" as const, spacing: 32, color: "#ffffff", changedAt: 10 };
		const grid = { kind: "grid" as const, spacing: 24, color: "#fbf6e9", changedAt: 20 };
		const a = { ...doc([]), paper: lined };
		const b = { ...doc([]), paper: grid };
		expect(mergeDocs(a, b).paper).toEqual(grid);
		expect(mergeDocs(b, a).paper).toEqual(grid);
		expect(mergeDocs(a, doc([])).paper).toEqual(lined);
		expect(parseDoc(serializeDoc(a))).toEqual(a);
		expect(parseDoc(serializeDoc(doc([]))).paper).toBeUndefined();
		// A broken paper entry is ignored rather than rejecting the file.
		const broken = JSON.stringify({ ...doc([]), paper: { kind: "zigzag" } });
		expect(parseDoc(broken).paper).toBeUndefined();
	});

	it("simulates two devices drawing and erasing offline", () => {
		const base = doc([stroke("shared", 1)]);
		// Device A erases the shared stroke and draws a new one.
		const devA = doc([stroke("fromA", 10)], ["shared"]);
		// Device B, still on the base version, draws something else.
		const devB = mergeDocs(base, doc([stroke("fromB", 11)]));
		const synced = mergeDocs(devA, devB);
		expect(synced.strokes.map((s) => s.id)).toEqual(["fromA", "fromB"]);
		expect(sameContent(synced, mergeDocs(devB, devA))).toBe(true);
	});
});

describe("helpers", () => {
	it("clamps heights", () => {
		expect(clampHeight(5)).toBe(MIN_HEIGHT);
		expect(clampHeight(1e9)).toBe(MAX_HEIGHT);
		expect(clampHeight(Number.NaN)).toBe(MIN_HEIGHT);
		expect(clampHeight(456.7)).toBe(457);
	});

	it("generates distinct ids", () => {
		const ids = new Set<string>();
		for (let i = 0; i < 1000; i++) ids.add(newStrokeId(1000, () => 0.5));
		expect(ids.size).toBe(1000);
	});

	it("rounds coordinates to 2 decimals and pressure to 3", () => {
		expect(roundPoints([1.23456, 2.34567, 0.123456])).toEqual([1.23, 2.35, 0.123]);
	});

	it("sameContent compares ids, tombstones and height", () => {
		expect(sameContent(doc([stroke("a")]), doc([stroke("a")]))).toBe(true);
		expect(sameContent(doc([stroke("a")]), doc([stroke("b")]))).toBe(false);
		expect(sameContent(doc([], ["a"]), doc([]))).toBe(false);
		expect(sameContent(doc([], [], 600), doc([], [], 700))).toBe(false);
	});
});
