/** Pen colors shown in the toolbar. Pure module, unit tested. */

/** "auto" is always offered first: it follows the theme's text color (black on light, white on dark). */
export const AUTO_COLOR = "auto";

/** Chosen to stay readable on both light and dark backgrounds. */
export const DEFAULT_PALETTE: readonly string[] = [
	"#e03e3e", // red
	"#f08c2e", // orange
	"#d4a017", // amber (darker than pure yellow so it shows on white)
	"#2f9e5b", // green
	"#14a3a3", // teal
	"#2f6fe4", // blue
	"#7d4fd6", // violet
	"#e0559b", // pink
	"#9a6b4f", // brown
	"#868e96", // gray
];

export const MAX_PALETTE = 16;

export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Keeps valid, distinct #rrggbb colors (lower-cased), at most MAX_PALETTE; falls back to the default. */
export function sanitizePalette(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [...DEFAULT_PALETTE];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const c of raw) {
		if (!isHexColor(c)) continue;
		const lower = c.toLowerCase();
		if (seen.has(lower)) continue;
		seen.add(lower);
		out.push(lower);
		if (out.length >= MAX_PALETTE) break;
	}
	return out.length > 0 ? out : [...DEFAULT_PALETTE];
}

/** A color to offer when the user adds one: the first default not yet in the palette. */
export function nextColorToAdd(palette: readonly string[]): string {
	const used = new Set(palette.map((c) => c.toLowerCase()));
	return DEFAULT_PALETTE.find((c) => !used.has(c)) ?? "#000000";
}
