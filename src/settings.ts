import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import type { InputMode } from "./input";

export interface InkwellSettings {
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
	folder: "Inkwell",
	inputMode: "pen-only",
	defaultHeight: 600,
	penWidth: 3,
	eraserRadius: 12,
	showHeaderButton: true,
};

export function sanitizeSettings(raw: unknown): InkwellSettings {
	const s = { ...DEFAULT_SETTINGS, ...(typeof raw === "object" && raw !== null ? raw : {}) } as InkwellSettings;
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
			.setName("Canvas folder")
			.setDesc("Where new handwriting files (.json) are created. Existing canvases are not moved.")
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
			.setName("Pencil button in note header")
			.setDesc("Show a button at the top of each note that inserts a handwriting canvas.")
			.addToggle((toggle) =>
				toggle.setValue(s.showHeaderButton).onChange(async (value) => {
					s.showHeaderButton = value;
					await this.host.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Touch input")
			.setDesc("With a stylus, let your finger scroll the note while the pen writes.")
			.addDropdown((dd) =>
				dd
					.addOption("pen-only", "Pen and mouse draw, finger scrolls")
					.addOption("all", "Pen, mouse and finger all draw")
					.setValue(s.inputMode)
					.onChange(async (value) => {
						s.inputMode = value === "all" ? "all" : "pen-only";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Pen width")
			.setDesc("Base line width before pressure is applied.")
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
			.setName("Eraser size")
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
			.setName("New canvas height")
			.setDesc("Relative to a canvas width of 1000. You can extend a canvas later.")
			.addSlider((slider) =>
				slider
					.setLimits(200, 2000, 100)
					.setValue(s.defaultHeight)
					.setDynamicTooltip()
					.onChange(async (value) => {
						s.defaultHeight = value;
						await this.host.saveSettings();
					}),
			);
	}
}
