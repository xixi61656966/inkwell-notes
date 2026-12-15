/**
 * UI strings. Pure module (no Obsidian import) so it can be unit tested.
 * Placeholders look like {name}; every language must use the same placeholders.
 */

export type Lang = "en" | "zh";
export type LanguageSetting = "auto" | Lang;

const en = {
	pen: "Pen",
	highlighter: "Highlighter",
	eraser: "Eraser",
	color: "Color",
	width: "Thickness",
	clear: "Clear canvas",
	clearConfirm: "Tap again to clear the canvas (Undo restores it)",
	clearPage: "Clear this page",
	clearPageConfirm: "Tap again to clear this page (Undo restores it)",
	annotatePdf: "Annotate with Inkwell",
	ribbonAnnotatePdf: 'Annotate "{name}" with Inkwell',
	ribbonNoPdf: "Annotate a PDF (open a PDF first)",
	openInReader: "Open in Obsidian's PDF reader",
	zoomIn: "Zoom in",
	zoomOut: "Zoom out",
	fitWidth: "Fit width",
	pdfLoading: "Loading PDF…",
	pdfNoFile: "No PDF is open.",
	pdfLoadFailed: "Could not open {path}: {reason}",
	pdfInkMoveFailed: "Inkwell: could not move the ink file with the PDF: {reason}",
	pageOf: "{page} / {total}",
	textHighlight: "Highlight text",
	noTextOnPage: "This page has no selectable text (it may be a scanned image). Use the highlighter instead.",
	copyText: "Copy text",
	copyQuote: "Copy as quote with page link",
	deleteHighlight: "Delete highlight",
	pageLinkAlias: "{name}, p. {page}",
	copied: "Copied",
	copyFailed: "Could not copy: {reason}",
	themeColor: "Theme color",
	customColor: "Custom color…",
	setColors: "Pen colors",
	setColorsDesc:
		"Colors shown in the canvas toolbar, after the theme color (black on light themes, white on dark ones).",
	colorN: "Color {n}",
	removeColor: "Remove",
	addColor: "Add color",
	resetColors: "Reset to default colors",
	undo: "Undo",
	redo: "Redo",
	extend: "Extend canvas",
	fullscreen: "Full screen",
	exitFullscreen: "Exit full screen (Esc)",
	resizeHandle: "Drag to change the canvas height",
	statusNew: "New canvas — {path} will be created when you write.",
	loadError: "Cannot read {path}: {reason}. The file was not changed.",
	recoveryNotice: "Inkwell: {path} is unreadable, so it was left untouched. Your ink was saved to {copy}.",
	recoveryStatus: "File unreadable; ink saved to {copy}",
	recoveryFailed: "Inkwell: could not save ink: {reason}",
	saveFailedNotice: "Inkwell: could not save {path}: {reason}",
	saveFailedStatus: "Not saved — will retry on next change",
	blockMissingFile: 'Inkwell: this block needs a line like "file: Inkwell/my-canvas.json".',
	insertCanvas: "Insert handwriting canvas",
	newNote: "New handwriting note",
	ribbonInsertInto: 'Insert handwriting canvas into "{name}"',
	ribbonNoNote: "Insert handwriting canvas (open a note first)",
	canvasAddedAtEnd: "Inkwell: canvas added at the end of the note.",
	createCanvasFailed: "Inkwell: could not create canvas: {reason}",
	createNoteFailed: "Inkwell: could not create note: {reason}",
	noteNamePrefix: "Handwriting",
	setLanguage: "Language",
	setLanguageDesc: "Language of Inkwell's buttons, menus and messages. Command palette names change after Obsidian restarts.",
	langAuto: "Follow Obsidian",
	setFolder: "Canvas folder",
	setFolderDesc: "Where new handwriting files (.json) are created. Existing canvases are not moved.",
	setHeaderButton: "Pencil button in note header",
	setHeaderButtonDesc: "Show a button at the top of each note that inserts a handwriting canvas.",
	setTouch: "Touch input",
	setTouchDesc: "With a stylus, let your finger scroll the note while the pen writes.",
	touchPenOnly: "Pen and mouse draw, finger scrolls",
	touchAll: "Pen, mouse and finger all draw",
	setPenWidth: "Pen width",
	setPenWidthDesc: "Base line width before pressure is applied.",
	setEraser: "Eraser size",
	setHeight: "New canvas height",
	setHeightDesc: "Relative to a canvas width of 1000. You can extend a canvas later.",
};

export type StringKey = keyof typeof en;

const zh: Record<StringKey, string> = {
	pen: "笔",
	highlighter: "荧光笔",
	eraser: "橡皮擦",
	color: "颜色",
	width: "粗细",
	clear: "清空画布",
	clearConfirm: "再点一次清空画布（可以撤销）",
	clearPage: "清空本页",
	clearPageConfirm: "再点一次清空本页（可以撤销）",
	annotatePdf: "用 Inkwell 批注",
	ribbonAnnotatePdf: "用 Inkwell 批注“{name}”",
	ribbonNoPdf: "批注 PDF（请先打开一个 PDF）",
	openInReader: "在 Obsidian 的 PDF 阅读器中打开",
	zoomIn: "放大",
	zoomOut: "缩小",
	fitWidth: "适应宽度",
	pdfLoading: "正在加载 PDF…",
	pdfNoFile: "没有打开 PDF。",
	pdfLoadFailed: "无法打开 {path}：{reason}",
	pdfInkMoveFailed: "Inkwell：无法随 PDF 一起移动笔迹文件：{reason}",
	pageOf: "{page} / {total}",
	textHighlight: "高亮文字",
	noTextOnPage: "这一页没有可选的文字（可能是扫描图片），可以改用荧光笔。",
	copyText: "复制文字",
	copyQuote: "复制为带页码链接的引用",
	deleteHighlight: "删除高亮",
	pageLinkAlias: "{name}，第 {page} 页",
	copied: "已复制",
	copyFailed: "复制失败：{reason}",
	themeColor: "主题颜色",
	customColor: "自定义颜色…",
	setColors: "笔的颜色",
	setColorsDesc: "画布工具栏里显示的颜色，排在主题颜色（浅色主题下为黑色，深色主题下为白色）之后。",
	colorN: "颜色 {n}",
	removeColor: "删除",
	addColor: "添加颜色",
	resetColors: "恢复默认颜色",
	undo: "撤销",
	redo: "重做",
	extend: "加长画布",
	fullscreen: "全屏",
	exitFullscreen: "退出全屏（Esc）",
	resizeHandle: "拖动调整画布高度",
	statusNew: "新画布：开始书写后会创建 {path}。",
	loadError: "无法读取 {path}：{reason}。文件没有被修改。",
	recoveryNotice: "Inkwell：{path} 无法读取，因此没有改动它。你的笔迹已另存到 {copy}。",
	recoveryStatus: "文件无法读取，笔迹已另存到 {copy}",
	recoveryFailed: "Inkwell：无法保存笔迹：{reason}",
	saveFailedNotice: "Inkwell：无法保存 {path}：{reason}",
	saveFailedStatus: "未保存，下次修改时会重试",
	blockMissingFile: "Inkwell：这个代码块需要一行类似“file: Inkwell/my-canvas.json”的内容。",
	insertCanvas: "插入手写画布",
	newNote: "新建手写笔记",
	ribbonInsertInto: "在“{name}”中插入手写画布",
	ribbonNoNote: "插入手写画布（请先打开一篇笔记）",
	canvasAddedAtEnd: "Inkwell：画布已添加到笔记末尾。",
	createCanvasFailed: "Inkwell：无法创建画布：{reason}",
	createNoteFailed: "Inkwell：无法创建笔记：{reason}",
	noteNamePrefix: "手写笔记",
	setLanguage: "语言",
	setLanguageDesc: "Inkwell 的按钮、菜单和提示使用的语言。命令面板里的命令名称在重启 Obsidian 后更新。",
	langAuto: "跟随 Obsidian",
	setFolder: "画布文件夹",
	setFolderDesc: "新建的手写文件（.json）保存在哪里。已有的画布不会被移动。",
	setHeaderButton: "笔记顶部的铅笔按钮",
	setHeaderButtonDesc: "在每篇笔记顶部显示一个按钮，用来插入手写画布。",
	setTouch: "触摸输入",
	setTouchDesc: "使用手写笔时，可以让笔负责书写、手指负责滚动笔记。",
	touchPenOnly: "笔和鼠标书写，手指滚动",
	touchAll: "笔、鼠标和手指都能书写",
	setPenWidth: "笔的粗细",
	setPenWidthDesc: "未计入压感时的基础线宽。",
	setEraser: "橡皮擦大小",
	setHeight: "新画布高度",
	setHeightDesc: "以画布宽度 1000 为基准，之后可以随时加长。",
};

export const STRINGS: Record<Lang, Record<StringKey, string>> = { en, zh };

/** Names shown in the language picker, each in its own language. */
export const LANGUAGE_NAMES: Record<Lang, string> = { en: "English", zh: "简体中文" };

let current: Lang = "en";

/** Picks the UI language from the setting and Obsidian's language code (e.g. "zh", "zh-TW", "en-GB"). */
export function resolveLanguage(setting: LanguageSetting, appLanguage: string): Lang {
	if (setting === "en" || setting === "zh") return setting;
	return appLanguage.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function setLanguage(lang: Lang): void {
	current = lang;
}

export function getLanguage(): Lang {
	return current;
}

export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
	const template = STRINGS[current][key] ?? en[key];
	return template.replace(/\{(\w+)\}/g, (match, name: string) =>
		Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
	);
}
