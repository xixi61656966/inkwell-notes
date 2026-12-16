import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import { LANGUAGE_NAMES, LanguageSetting, t } from "./i18n";
import type { InputMode } from "./input";
import {
	addPaletteColor,
	AUTO_COLOR,
	DEFAULT_PALETTE,
	isHexColor,
	MAX_PALETTE,
	migrateColor,
	migratePalette,
	nextColorToAdd,
	sanitizePalette,
} from "./palette";
import { DEFAULT_HIGHLIGHTER_COLOR } from "./tools";
import { DEFAULT_MARK_COLOR, DEFAULT_MARK_STYLE, MARK_COLORS } from "./marks";
import { MARK_STYLES, MarkStyle } from "./model";
import { DEFAULT_PAPER, isPaper, Paper } from "./paper";
import { isPenType, PenType } from "./geometry";
import { DEFAULT_FONT_SIZE } from "./objects";

export interface InkwellSettings {
	/** UI language; "auto" follows Obsidian's language. */
	language: LanguageSetting;
	/** Inkwell's folder: new canvases (in "folder" mode) and PDF ink (always, under PDF/). */
	folder: string;
	/** Where new canvas files go: Inkwell's folder, or Obsidian's attachment location for the note. */
	canvasLocation: "folder" | "attachments";
	/** Where PDF ink files go: Inkwell's folder (under PDF/), or the PDF's attachment folder. */
	pdfLocation: "folder" | "attachments";
	/** Where a PDF's new annotation note goes: next to the PDF, or Obsidian's location for new notes. */
	annotationNoteLocation: "pdf" | "default";
	inputMode: InputMode;
	/** Height of new canvases in logical units (canvas width is always 1000). */
	defaultHeight: number;
	/** Base pen width in logical units. */
	penWidth: number;
	/** Eraser radius in logical units. */
	eraserRadius: number;
	/** Show a pencil button in each note's header. */
	showHeaderButton: boolean;
	/** Pen colors in the canvas toolbar (#rrggbb), after the theme color. */
	palette: string[];
	/** Highlight colors: PDF text marks and the highlighter (#rrggbb). */
	markPalette: string[];
	/** Last color used with each tool ("auto" or #rrggbb). */
	penColor: string;
	highlighterColor: string;
	/** Highlighter width in logical units. */
	highlighterWidth: number;
	/** Color and style for new PDF text marks. */
	markColor: string;
	markStyle: MarkStyle;
	/** Show Inkwell's toolbar and ink in Obsidian's PDF reader. */
	showPdfTools: boolean;
	/** Pausing at the end of a stroke turns it into a clean line or shape. */
	shapeSnap: boolean;
	/** Paper for new canvases. */
	defaultPaper: Paper;
	/** PDFs (vault paths) shown with writable margins around their pages. */
	marginPdfs: string[];
	/** "partial" erases only what the eraser touches; "stroke" removes whole strokes. */
	eraserMode: "partial" | "stroke";
	/** Pen type for new pen strokes. */
	penType: PenType;
	/** Two-finger tap undoes, three-finger tap redoes. */
	tapGestures: boolean;
	/** Color ("auto" or #rrggbb) and size (canvas units) of new text boxes. */
	textColor: string;
	textSize: number;
}

export const DEFAULT_SETTINGS: InkwellSettings = {
	language: "auto",
	folder: "Inkwell",
	canvasLocation: "folder",
	pdfLocation: "folder",
	annotationNoteLocation: "pdf",
	inputMode: "pen-only",
	defaultHeight: 1000,
	penWidth: 3,
	eraserRadius: 12,
	showHeaderButton: true,
	palette: [...DEFAULT_PALETTE],
	markPalette: [...MARK_COLORS],
	penColor: AUTO_COLOR,
	highlighterColor: DEFAULT_HIGHLIGHTER_COLOR,
	highlighterWidth: 16,
	markColor: DEFAULT_MARK_COLOR,
	markStyle: DEFAULT_MARK_STYLE,
	showPdfTools: true,
	shapeSnap: true,
	defaultPaper: { ...DEFAULT_PAPER },
	marginPdfs: [],
	eraserMode: "partial",
	penType: "gel",
	tapGestures: true,
	textColor: AUTO_COLOR,
	textSize: DEFAULT_FONT_SIZE,
};

function isToolColor(value: unknown): value is string {
	return value === AUTO_COLOR || isHexColor(value);
}

export function sanitizeSettings(raw: unknown): InkwellSettings {
	const s = { ...DEFAULT_SETTINGS, ...(typeof raw === "object" && raw !== null ? raw : {}) } as InkwellSettings;
	if (s.language !== "auto" && s.language !== "en" && s.language !== "zh") s.language = DEFAULT_SETTINGS.language;
	if (typeof s.folder !== "string") s.folder = DEFAULT_SETTINGS.folder;
	if (s.canvasLocation !== "folder" && s.canvasLocation !== "attachments") {
		s.canvasLocation = DEFAULT_SETTINGS.canvasLocation;
	}
	if (s.pdfLocation !== "folder" && s.pdfLocation !== "attachments") s.pdfLocation = DEFAULT_SETTINGS.pdfLocation;
	if (s.annotationNoteLocation !== "pdf" && s.annotationNoteLocation !== "default") {
		s.annotationNoteLocation = DEFAULT_SETTINGS.annotationNoteLocation;
	}
	if (s.inputMode !== "pen-only" && s.inputMode !== "all") s.inputMode = DEFAULT_SETTINGS.inputMode;
	if (typeof s.defaultHeight !== "number" || !Number.isFinite(s.defaultHeight)) {
		s.defaultHeight = DEFAULT_SETTINGS.defaultHeight;
	}
	if (typeof s.penWidth !== "number" || !(s.penWidth > 0)) s.penWidth = DEFAULT_SETTINGS.penWidth;
	if (typeof s.eraserRadius !== "number" || !(s.eraserRadius > 0)) s.eraserRadius = DEFAULT_SETTINGS.eraserRadius;
	if (typeof s.showHeaderButton !== "boolean") s.showHeaderButton = DEFAULT_SETTINGS.showHeaderButton;
	// Old default colors move to the new palette; colors the user picked are kept.
	s.palette = migratePalette(sanitizePalette(s.palette));
	const hadMarkPalette = typeof raw === "object" && raw !== null && "markPalette" in raw;
	s.markPalette = sanitizePalette(s.markPalette, MARK_COLORS);
	if (!isToolColor(s.penColor)) s.penColor = DEFAULT_SETTINGS.penColor;
	else s.penColor = migrateColor(s.penColor);
	if (!isToolColor(s.highlighterColor)) s.highlighterColor = DEFAULT_SETTINGS.highlighterColor;
	else s.highlighterColor = migrateColor(s.highlighterColor);
	if (isHexColor(s.markColor)) s.markColor = migrateColor(s.markColor);
	if (isHexColor(s.textColor)) s.textColor = migrateColor(s.textColor);
	if (typeof s.highlighterWidth !== "number" || !(s.highlighterWidth > 0)) {
		s.highlighterWidth = DEFAULT_SETTINGS.highlighterWidth;
	}
	if (!isHexColor(s.markColor)) s.markColor = DEFAULT_SETTINGS.markColor;
	else s.markColor = s.markColor.toLowerCase();
	// First run with editable highlight colors: keep a custom color picked before.
	if (!hadMarkPalette) {
		s.markPalette = addPaletteColor(s.markPalette, s.markColor);
		if (isHexColor(s.highlighterColor)) s.markPalette = addPaletteColor(s.markPalette, s.highlighterColor);
	}
	if (!(MARK_STYLES as readonly string[]).includes(s.markStyle)) s.markStyle = DEFAULT_SETTINGS.markStyle;
	if (typeof s.showPdfTools !== "boolean") s.showPdfTools = DEFAULT_SETTINGS.showPdfTools;
	if (typeof s.shapeSnap !== "boolean") s.shapeSnap = DEFAULT_SETTINGS.shapeSnap;
	if (!isPaper(s.defaultPaper)) s.defaultPaper = { ...DEFAULT_PAPER };
	if (s.eraserMode !== "partial" && s.eraserMode !== "stroke") s.eraserMode = DEFAULT_SETTINGS.eraserMode;
	if (!isPenType(s.penType)) s.penType = DEFAULT_SETTINGS.penType;
	if (typeof s.tapGestures !== "boolean") s.tapGestures = DEFAULT_SETTINGS.tapGestures;
	if (!isToolColor(s.textColor)) s.textColor = DEFAULT_SETTINGS.textColor;
	if (typeof s.textSize !== "number" || !(s.textSize >= 6 && s.textSize <= 200)) s.textSize = DEFAULT_SETTINGS.textSize;
	s.marginPdfs = Array.isArray(s.marginPdfs) ? s.marginPdfs.filter((p): p is string => typeof p === "string") : [];
	return s;
}

export interface SettingsHost {
	settings: InkwellSettings;
	saveSettings(): Promise<void>;
	/** Opens the import from the earlier Unified Handwriting plugin. */
	openLegacyImport?: () => void;
	/** Moves existing PDF ink files to where the settings now say they belong. */
	relocatePdfInk?: () => Promise<void>;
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
			.setName(t("setCanvasLocation"))
			.setDesc(t("setCanvasLocationDesc"))
			.addDropdown((dd) =>
				dd
					.addOption("folder", t("canvasLocationFolder"))
					.addOption("attachments", t("canvasLocationAttachments"))
					.setValue(s.canvasLocation)
					.onChange(async (value) => {
						s.canvasLocation = value === "attachments" ? "attachments" : "folder";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t("setPdfLocation"))
			.setDesc(t("setPdfLocationDesc"))
			.addDropdown((dd) =>
				dd
					.addOption("folder", t("pdfLocationFolder"))
					.addOption("attachments", t("pdfLocationAttachments"))
					.setValue(s.pdfLocation)
					.onChange(async (value) => {
						s.pdfLocation = value === "attachments" ? "attachments" : "folder";
						await this.host.saveSettings();
						// Existing ink files follow, so every PDF keeps its annotations.
						await this.host.relocatePdfInk?.();
					}),
			);

		new Setting(containerEl)
			.setName(t("setNoteLocation"))
			.setDesc(t("setNoteLocationDesc"))
			.addDropdown((dd) =>
				dd
					.addOption("pdf", t("noteLocationPdf"))
					.addOption("default", t("noteLocationDefault"))
					.setValue(s.annotationNoteLocation)
					.onChange(async (value) => {
						s.annotationNoteLocation = value === "default" ? "default" : "pdf";
						await this.host.saveSettings();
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
			.setName(t("setShapeSnap"))
			.setDesc(t("setShapeSnapDesc"))
			.addToggle((toggle) =>
				toggle.setValue(s.shapeSnap).onChange(async (value) => {
					s.shapeSnap = value;
					await this.host.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName(t("setTapGestures"))
			.setDesc(t("setTapGesturesDesc"))
			.addToggle((toggle) =>
				toggle.setValue(s.tapGestures).onChange(async (value) => {
					s.tapGestures = value;
					await this.host.saveSettings();
				}),
			);

		this.displayPalette(containerEl);

		const openImport = this.host.openLegacyImport;
		if (openImport) {
			new Setting(containerEl)
				.setName(t("setLegacy"))
				.setDesc(t("setLegacyDesc"))
				.addButton((b) => b.setButtonText(t("legacyImport")).onClick(() => openImport()));
		}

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

	/** One row per pen color, with add / remove / reset. */
	private displayPalette(containerEl: HTMLElement): void {
		const s = this.host.settings;
		new Setting(containerEl).setName(t("setColors")).setDesc(t("setColorsDesc")).setHeading();

		s.palette.forEach((color, i) => {
			new Setting(containerEl)
				.setName(t("colorN", { n: i + 1 }))
				.addColorPicker((picker) =>
					picker.setValue(color).onChange(async (value) => {
						s.palette[i] = value.toLowerCase();
						await this.host.saveSettings();
					}),
				)
				.addExtraButton((btn) =>
					btn
						.setIcon("trash-2")
						.setTooltip(t("removeColor"))
						.setDisabled(s.palette.length <= 1)
						.onClick(async () => {
							if (s.palette.length <= 1) return;
							s.palette.splice(i, 1);
							await this.host.saveSettings();
							this.display();
						}),
				);
		});

		new Setting(containerEl)
			.addButton((btn) =>
				btn
					.setButtonText(t("addColor"))
					.setDisabled(s.palette.length >= MAX_PALETTE)
					.onClick(async () => {
						if (s.palette.length >= MAX_PALETTE) return;
						s.palette.push(nextColorToAdd(s.palette));
						await this.host.saveSettings();
						this.display();
					}),
			)
			.addButton((btn) =>
				btn.setButtonText(t("resetColors")).onClick(async () => {
					s.palette = [...DEFAULT_PALETTE];
					await this.host.saveSettings();
					this.display();
				}),
			);
	}
}
