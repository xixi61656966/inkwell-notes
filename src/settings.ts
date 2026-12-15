import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import { LANGUAGE_NAMES, LanguageSetting, t } from "./i18n";
import type { InputMode } from "./input";

export interface InkwellSettings {
	/** UI language; "auto" follows Obsidian's language. */
	language: LanguageSetting;
	/** Vault folder where new canvas JSON files are created. */
	folder: string;
	inputMode: InputMode;
	/** Height of new canvases in logical units (canvas width is always 1000). */
	defaultHeight: number;
	/** Base pen width in logical units. */
	penWidth: number;
	/** Eraser radius in logical units. */
	eraserRadius: number;
	/** Show a pencil button in each note's header. */
	showHeaderButton: boolean;
}

export const DEFAULT_SETTINGS: InkwellSettings = {
	language: "auto",
	folder: "Inkwell",
	inputMode: "pen-only",
	defaultHeight: 1000,
	penWidth: 3,
	eraserRadius: 12,
	showHeaderButton: true,
};

export function sanitizeSettings(raw: unknown): InkwellSettings {
	const s = { ...DEFAULT_SETTINGS, ...(typeof raw === "object" && raw !== null ? raw : {}) } as InkwellSettings;
	if (s.language !== "auto" && s.language !== "en" && s.language !== "zh") s.language = DEFAULT_SETTINGS.language;
	if (typeof s.folder !== "string") s.folder = DEFAULT_SETTINGS.folder;
	if (s.inputMode !== "pen-only" && s.inputMode !== "all") s.inputMode = DEFAULT_SETTINGS.inputMode;
	if (typeof s.defaultHeight !== "number" || !Number.isFinite(s.defaultHeight)) {
		s.defaultHeight = DEFAULT_SETTINGS.defaultHeight;
	}
	if (typeof s.penWidth !== "number" || !(s.penWidth > 0)) s.penWidth = DEFAULT_SETTINGS.penWidth;
	if (typeof s.eraserRadius !== "number" || !(s.eraserRadius > 0)) s.eraserRadius = DEFAULT_SETTINGS.eraserRadius;
	if (typeof s.showHeaderButton !== "boolean") s.showHeaderButton = DEFAULT_SETTINGS.showHeaderButton;
	return s;
}

export interface SettingsHost {
	settings: InkwellSettings;
	saveSettings(): Promise<void>;
}

export class InkwellSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly host: Plugin & SettingsHost,
	) {
		super(app, host);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.host.settings;
		containerEl.empty();

		new Setting(containerEl)
			.setName(t("setLanguage"))
			.setDesc(t("setLanguageDesc"))
			.addDropdown((dd) =>
				dd
					.addOption("auto", t("langAuto"))
					.addOption("en", LANGUAGE_NAMES.en)
					.addOption("zh", LANGUAGE_NAMES.zh)
					.setValue(s.language)
					.onChange(async (value) => {
						s.language = value === "en" || value === "zh" ? value : "auto";
						await this.host.saveSettings();
						this.display(); // Redraw this page in the new language.
					}),
			);

		new Setting(containerEl)
			.setName(t("setFolder"))
			.setDesc(t("setFolderDesc"))
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.folder)
					.setValue(s.folder)
					.onChange(async (value) => {
						s.folder = value.trim() || DEFAULT_SETTINGS.folder;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t("setHeaderButton"))
			.setDesc(t("setHeaderButtonDesc"))
			.addToggle((toggle) =>
				toggle.setValue(s.showHeaderButton).onChange(async (value) => {
					s.showHeaderButton = value;
					await this.host.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName(t("setTouch"))
			.setDesc(t("setTouchDesc"))
			.addDropdown((dd) =>
				dd
					.addOption("pen-only", t("touchPenOnly"))
					.addOption("all", t("touchAll"))
					.setValue(s.inputMode)
					.onChange(async (value) => {
						s.inputMode = value === "all" ? "all" : "pen-only";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t("setPenWidth"))
			.setDesc(t("setPenWidthDesc"))
			.addSlider((slider) =>
				slider
					.setLimits(1, 12, 0.5)
					.setValue(s.penWidth)
					.setDynamicTooltip()
					.onChange(async (value) => {
						s.penWidth = value;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t("setEraser"))
			.addSlider((slider) =>
				slider
					.setLimits(4, 40, 1)
					.setValue(s.eraserRadius)
					.setDynamicTooltip()
					.onChange(async (value) => {
						s.eraserRadius = value;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t("setHeight"))
			.setDesc(t("setHeightDesc"))
			.addSlider((slider) =>
				slider
					.setLimits(200, 3000, 100)
					.setValue(s.defaultHeight)
					.setDynamicTooltip()
					.onChange(async (value) => {
						s.defaultHeight = value;
						await this.host.saveSettings();
					}),
			);
	}
}
