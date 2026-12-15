/** Pen colors shown in the toolbar. Pure module, unit tested. */

/** "auto" is always offered first: it follows the theme's text color (black on light, white on dark). */
export const AUTO_COLOR = "auto";

/**
 * Pure, vivid colors in the spirit of the four annotation colors (amber
 * #ffb300, blue #1a5cff, pink #ff2e7e, red #e50914), which are part of it.
 */
export const DEFAULT_PALETTE: readonly string[] = [
	"#e50914", // red
	"#ff6a00", // orange
	"#ffb300", // amber
	"#00b37e", // emerald
	"#00a3ff", // sky blue
	"#1a5cff", // blue
	"#7b2cff", // violet
	"#ff2e7e", // pink
	"#8b5a2b", // brown
	"#6b7280", // gray
];

/** Default pen palettes of earlier versions, in the same order as DEFAULT_PALETTE. */
const OLD_PALETTES: readonly (readonly string[])[] = [
	["#e03e3e", "#f08c2e", "#d4a017", "#2f9e5b", "#14a3a3", "#2f6fe4", "#7d4fd6", "#e0559b", "#9a6b4f", "#868e96"],
	["#b4533f", "#c27c3e", "#b08d3c", "#5e8061", "#3e7c80", "#4a6c9b", "#7a669e", "#b0657a", "#8a6d55", "#6e7681"],
];

/** Other default colors of earlier versions (highlighter, PDF marks), and what each one becomes now. */
const LEGACY_COLORS: Record<string, string> = {
	"#ffd43b": "#ffb300",
	"#ecc25a": "#ffb300",
	"#e2b04a": "#ffb300",
	"#6f9bd1": "#1a5cff",
	"#d6849c": "#ff2e7e",
	"#c8644f": "#e50914",
	"#7fae8a": "#00b37e",
};
for (const old of OLD_PALETTES) old.forEach((c, i) => (LEGACY_COLORS[c] = DEFAULT_PALETTE[i]));

/** The current equivalent of an old default color; any other color is kept as it is. */
export function migrateColor(color: string): string {
	return LEGACY_COLORS[color.toLowerCase()] ?? color;
}

/** An untouched old default palette becomes the new one; a customized palette is kept. */
export function migratePalette(palette: readonly string[]): string[] {
	const same = OLD_PALETTES.some(
		(old) => palette.length === old.length && palette.every((c, i) => c.toLowerCase() === old[i]),
	);
	return same ? [...DEFAULT_PALETTE] : [...palette];
}

export const MAX_PALETTE = 16;

export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** The palette with `color` added at the end (no duplicates, at most MAX_PALETTE colors). */
export function addPaletteColor(palette: readonly string[], color: string): string[] {
	const c = color.toLowerCase();
	if (!isHexColor(c) || palette.includes(c) || palette.length >= MAX_PALETTE) return [...palette];
	return [...palette, c];
}

/** The palette without `color`; the last color is never removed. */
export function removePaletteColor(palette: readonly string[], color: string): string[] {
	if (palette.length <= 1) return [...palette];
	return palette.filter((c) => c !== color.toLowerCase());
}

/**
 * Keeps valid, distinct #rrggbb colors (lower-cased), at most MAX_PALETTE;
 * falls back to `fallback` (the pen palette by default).
 */
export function sanitizePalette(raw: unknown, fallback: readonly string[] = DEFAULT_PALETTE): string[] {
	if (!Array.isArray(raw)) return [...fallback];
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
	return out.length > 0 ? out : [...fallback];
}

/** A color to offer when the user adds one: the first default not yet in the palette. */
export function nextColorToAdd(palette: readonly string[]): string {
	const used = new Set(palette.map((c) => c.toLowerCase()));
	return DEFAULT_PALETTE.find((c) => !used.has(c)) ?? "#000000";
}
