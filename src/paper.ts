/** Paper backgrounds for canvases (lined, grid, dots, Cornell). Pure module, unit tested. */

export type PaperKind = "blank" | "lined" | "grid" | "dots" | "cornell";

export const PAPER_KINDS: readonly PaperKind[] = ["blank", "lined", "grid", "dots", "cornell"];

export interface Paper {
	kind: PaperKind;
	/** Distance between lines (or dots), in canvas units (the canvas is 1000 wide). */
	spacing: number;
	/** Paper color, or "transparent" to show the note's background. */
	color: string;
	/** When it was last changed (ms); the latest change wins when devices merge. */
	changedAt: number;
}

export const PAPER_SPACINGS: readonly number[] = [24, 32, 44];

/** Paper colors, from plain white to a dark "blackboard". */
export const PAPER_COLORS: readonly string[] = [
	"transparent",
	"#ffffff",
	"#fbf6e9",
	"#f2f3f5",
	"#eef5ec",
	"#eef3fb",
	"#1f2125",
];

export const DEFAULT_PAPER: Paper = { kind: "blank", spacing: 32, color: "transparent", changedAt: 0 };

export function isPaper(value: unknown): value is Paper {
	if (typeof value !== "object" || value === null) return false;
	const p = value as Record<string, unknown>;
	return (
		typeof p.kind === "string" &&
		(PAPER_KINDS as readonly string[]).includes(p.kind) &&
		typeof p.spacing === "number" &&
		p.spacing >= 8 &&
		p.spacing <= 200 &&
		typeof p.color === "string" &&
		(p.color === "transparent" || /^#[0-9a-fA-F]{6}$/.test(p.color)) &&
		typeof p.changedAt === "number" &&
		Number.isFinite(p.changedAt)
	);
}

/** Relative luminance of a #rrggbb color (0 black .. 1 white). */
export function luminance(hex: string): number {
	const n = Number.parseInt(hex.slice(1), 16);
	const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** Whether the paper is dark (then "theme color" ink is drawn light). Null for transparent paper. */
export function paperIsDark(p: Paper): boolean | null {
	if (p.color === "transparent") return null;
	return luminance(p.color) < 0.3;
}

export interface Guides {
	/** Thin lines, flat x1, y1, x2, y2. */
	lines: number[];
	/** Emphasized lines (Cornell margins), flat x1, y1, x2, y2. */
	strong: number[];
	/** Dots, flat x, y. */
	dots: number[];
}

/** The guides to draw on a `width` x `height` canvas. */
export function paperGuides(p: Paper, width: number, height: number): Guides {
	const g: Guides = { lines: [], strong: [], dots: [] };
	const s = Math.max(8, p.spacing);
	switch (p.kind) {
		case "lined":
			for (let y = s * 2; y < height; y += s) g.lines.push(0, y, width, y);
			break;
		case "grid":
			for (let y = s; y < height; y += s) g.lines.push(0, y, width, y);
			for (let x = s; x < width; x += s) g.lines.push(x, 0, x, height);
			break;
		case "dots":
			for (let y = s; y < height; y += s) for (let x = s; x < width; x += s) g.dots.push(x, y);
			break;
		case "cornell": {
			// Title band at the top, a cue column on the left, a summary band at the bottom.
			const cue = Math.round(width * 0.28);
			const top = s * 2;
			const summary = Math.max(top + s * 4, height - s * 6);
			g.strong.push(0, top, width, top);
			g.strong.push(cue, top, cue, summary);
			g.strong.push(0, summary, width, summary);
			for (let y = top + s; y < summary; y += s) g.lines.push(cue, y, width, y);
			break;
		}
		default:
			break;
	}
	return g;
}
