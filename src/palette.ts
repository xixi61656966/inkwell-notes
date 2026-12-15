/** Pen colors shown in the toolbar. Pure module, unit tested. */

/** "auto" is always offered first: it follows the theme's text color (black on light, white on dark). */
export const AUTO_COLOR = "auto";

/**
 * Muted, refined tones of middle lightness (relative luminance about 0.15–0.29),
 * so ink reads well on white paper and on dark themes alike.
 */
export const DEFAULT_PALETTE: readonly string[] = [
	"#b4533f", // brick red
	"#c27c3e", // caramel
	"#b08d3c", // antique gold
	"#5e8061", // sage
	"#3e7c80", // celadon teal
	"#4a6c9b", // mist blue
	"#7a669e", // dusk violet
	"#b0657a", // dusty rose
	"#8a6d55", // mocha
	"#6e7681", // graphite
];

/** Default colors of earlier versions, and what each one becomes now. */
const LEGACY_COLORS: Record<string, string> = {
	// Pen palette
	"#e03e3e": "#b4533f",
	"#f08c2e": "#c27c3e",
	"#d4a017": "#b08d3c",
	"#2f9e5b": "#5e8061",
	"#14a3a3": "#3e7c80",
	"#2f6fe4": "#4a6c9b",
	"#7d4fd6": "#7a669e",
	"#e0559b": "#b0657a",
	"#9a6b4f": "#8a6d55",
	"#868e96": "#6e7681",
	// Highlighter
	"#ffd43b": "#ecc25a",
	// PDF text marks
	"#ffb300": "#e2b04a",
	"#1a5cff": "#6f9bd1",
	"#ff2e7e": "#d6849c",
	"#e50914": "#c8644f",
};

const OLD_DEFAULT_PALETTE = Object.keys(LEGACY_COLORS).slice(0, 10);

/** The current equivalent of an old default color; any other color is kept as it is. */
export function migrateColor(color: string): string {
	return LEGACY_COLORS[color.toLowerCase()] ?? color;
}

/** An untouched old default palette becomes the new one; a customized palette is kept. */
export function migratePalette(palette: readonly string[]): string[] {
	const same =
		palette.length === OLD_DEFAULT_PALETTE.length && palette.every((c, i) => c.toLowerCase() === OLD_DEFAULT_PALETTE[i]);
	return same ? [...DEFAULT_PALETTE] : [...palette];
}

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
