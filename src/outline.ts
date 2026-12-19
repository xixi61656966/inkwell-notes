/**
 * A PDF's outline (bookmarks / table of contents), flattened into sections
 * so search results can be grouped by chapter. Pure module, unit tested.
 */

/** An outline entry with its target page already resolved (null when it has none). */
export interface OutlineNode {
	title: string;
	page: number | null;
	/** How far down that page it starts (page units; absent = the top). */
	y?: number;
	items: OutlineNode[];
}

export interface Section {
	title: string;
	/** First page (1-based). */
	page: number;
	/** How far down that page it starts (page units). */
	y: number;
	depth: number;
	/** Titles of the enclosing sections, outermost first. */
	parents: string[];
}

/** All entries with a page, in page order (and from top to bottom; a section before its subsections). */
export function flattenOutline(nodes: readonly OutlineNode[]): Section[] {
	const out: Section[] = [];
	const walk = (list: readonly OutlineNode[], depth: number, parents: string[]) => {
		for (const n of list) {
			const title = n.title.replace(/\s+/g, " ").trim();
			if (n.page !== null && n.page >= 1) out.push({ title, page: n.page, y: n.y ?? 0, depth, parents });
			walk(n.items, depth + 1, title ? [...parents, title] : parents);
		}
	};
	walk(nodes, 0, []);
	// Entries at the same place keep their outline order (parent before child).
	return out.map((s, i) => ({ s, i })).sort((a, b) => a.s.page - b.s.page || a.s.y - b.s.y || a.i - b.i).map(({ s }) => s);
}

/** Headings are often linked a hair below the top of their own letters. */
const SLACK = 6;

/** The section a place on a page belongs to: the last one starting at or above it; -1 before the first. */
export function sectionOf(sections: readonly Section[], page: number, y = Infinity): number {
	let lo = 0;
	let hi = sections.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const s = sections[mid];
		if (s.page < page || (s.page === page && s.y <= y + SLACK)) {
			found = mid;
			lo = mid + 1;
		} else hi = mid - 1;
	}
	return found;
}
