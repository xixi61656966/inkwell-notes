import { afterEach, describe, expect, it } from "vitest";
import { Lang, resolveLanguage, setLanguage, STRINGS, StringKey, t } from "../src/i18n";

function placeholders(s: string): string[] {
	return (s.match(/\{\w+\}/g) ?? []).sort();
}

afterEach(() => setLanguage("en"));

describe("resolveLanguage", () => {
	it("uses an explicit choice", () => {
		expect(resolveLanguage("zh", "en")).toBe("zh");
		expect(resolveLanguage("en", "zh")).toBe("en");
	});

	it("follows Obsidian when set to auto", () => {
		expect(resolveLanguage("auto", "zh")).toBe("zh");
		expect(resolveLanguage("auto", "zh-TW")).toBe("zh");
		expect(resolveLanguage("auto", "en")).toBe("en");
		expect(resolveLanguage("auto", "de")).toBe("en");
		expect(resolveLanguage("auto", "")).toBe("en");
	});
});

describe("translations", () => {
	const langs = Object.keys(STRINGS) as Lang[];
	const keys = Object.keys(STRINGS.en) as StringKey[];

	it("every language has every string, with the same placeholders", () => {
		for (const lang of langs) {
			for (const key of keys) {
				const s = STRINGS[lang][key];
				expect(s, `${lang}.${key}`).toBeTruthy();
				expect(placeholders(s), `${lang}.${key}`).toEqual(placeholders(STRINGS.en[key]));
			}
		}
	});

	it("fills placeholders and switches language", () => {
		expect(t("ribbonInsertInto", { name: "Diary" })).toBe('Insert handwriting canvas into "Diary"');
		setLanguage("zh");
		expect(t("ribbonInsertInto", { name: "日记" })).toBe("在“日记”中插入手写画布");
		expect(t("pen")).toBe("笔");
	});

	it("leaves unknown placeholders visible instead of dropping them", () => {
		expect(t("loadError", { path: "a.json" })).toBe("Cannot read a.json: {reason}. The file was not changed.");
	});
});
