import { describe, expect, it } from "vitest";
import { recognizeShape, snapAngle } from "../src/shapes";

/** A deterministic wobble so "hand-drawn" input is reproducible. */
function wobble(i: number, amount: number): number {
	return Math.sin(i * 1.7) * amount + Math.cos(i * 0.9) * amount * 0.5;
}

function flat(pts: [number, number][]): number[] {
	return pts.flatMap(([x, y]) => [x, y, 0.5]);
}

function drawPolygon(vertices: [number, number][], perEdge = 15, noise = 1.5): number[] {
	const pts: [number, number][] = [];
	let k = 0;
	for (let i = 0; i < vertices.length; i++) {
		const [ax, ay] = vertices[i];
		const [bx, by] = vertices[(i + 1) % vertices.length];
		for (let s = 0; s < perEdge; s++, k++) {
			const t = s / perEdge;
			pts.push([ax + (bx - ax) * t + wobble(k, noise), ay + (by - ay) * t + wobble(k + 3, noise)]);
		}
	}
	pts.push([vertices[0][0] + 2, vertices[0][1] + 1]); // nearly closed
	return flat(pts);
}

function bounds(points: number[]) {
	const xs = points.filter((_, i) => i % 3 === 0);
	const ys = points.filter((_, i) => i % 3 === 1);
	return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

describe("snapAngle", () => {
	it("snaps near 0/45/90 degrees and leaves other angles", () => {
		expect(snapAngle((3 * Math.PI) / 180)).toBe(0);
		expect(snapAngle((47 * Math.PI) / 180)).toBeCloseTo(Math.PI / 4);
		expect(snapAngle((30 * Math.PI) / 180)).toBeCloseTo((30 * Math.PI) / 180);
	});
});

describe("recognizeShape", () => {
	it("straightens a wobbly, slightly tilted line and snaps it horizontal", () => {
		const pts: [number, number][] = [];
		for (let i = 0; i <= 40; i++) pts.push([10 + i * 5, 100 + i * 0.15 + wobble(i, 1)]);
		const shape = recognizeShape(flat(pts));
		expect(shape?.kind).toBe("line");
		const ys = shape!.points.filter((_, i) => i % 3 === 1);
		expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1e-6);
	});

	it("recognizes a rectangle and squares it to the bounding box", () => {
		const shape = recognizeShape(drawPolygon([[0, 0], [200, 0], [200, 120], [0, 120]]));
		expect(shape?.kind).toBe("rectangle");
		const b = bounds(shape!.points);
		expect(b.maxX - b.minX).toBeGreaterThan(195);
		expect(b.maxY - b.minY).toBeGreaterThan(115);
	});

	it("recognizes a triangle", () => {
		expect(recognizeShape(drawPolygon([[100, 0], [200, 170], [0, 170]]))?.kind).toBe("triangle");
	});

	it("recognizes circles and ellipses", () => {
		const circle: [number, number][] = [];
		for (let i = 0; i <= 60; i++) {
			const a = (i / 60) * Math.PI * 2;
			circle.push([100 + 80 * Math.cos(a) + wobble(i, 2), 100 + 80 * Math.sin(a) + wobble(i + 5, 2)]);
		}
		expect(recognizeShape(flat(circle))?.kind).toBe("circle");

		const ellipse: [number, number][] = [];
		for (let i = 0; i <= 60; i++) {
			const a = (i / 60) * Math.PI * 2;
			ellipse.push([200 + 150 * Math.cos(a) + wobble(i, 2), 100 + 60 * Math.sin(a) + wobble(i + 5, 2)]);
		}
		expect(recognizeShape(flat(ellipse))?.kind).toBe("ellipse");
	});

	it("leaves handwriting and tiny strokes alone", () => {
		// An open zig-zag (like a letter "w") is neither a line nor closed.
		const w = flat([[0, 0], [20, 60], [40, 10], [60, 60], [80, 0]]);
		expect(recognizeShape(w)).toBeNull();
		expect(recognizeShape(flat([[0, 0], [2, 2], [3, 1], [1, 3]]))).toBeNull();
		// A closed squiggle with many sharp turns is not a circle.
		const star: [number, number][] = [];
		for (let i = 0; i <= 10; i++) {
			const r = i % 2 === 0 ? 100 : 35;
			const a = (i / 10) * Math.PI * 2;
			star.push([100 + r * Math.cos(a), 100 + r * Math.sin(a)]);
		}
		expect(recognizeShape(flat(star))).toBeNull();
	});
});
