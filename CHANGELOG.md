# Changelog

All notable changes to Inkwell are listed here. Versions follow the plugin's `manifest.json`.

## 0.2.1 — 2026-12-22

- Paste images: the picture button has a "Paste image" entry on canvases and PDFs, and Ctrl/Cmd + V puts a copied image straight onto the PDF page you are reading.
- Fixed: the PDF search list could keep showing the previous word's results when the new word had just as many; Enter now starts from the first result of a new search.

## 0.2.0 — 2026-12-19

- New look for everything that floats: the toolbar is split into capsules by purpose (tools, color and size, undo, pages, reading aids); panels, popovers and cards share one borderless surface, one set of corner sizes and one shadow in light and dark themes; a chosen tool or option shows as a neutral tile, so the only strong colors on screen are your ink's.
- The annotation list shows each mark's own style and color next to its text, with the page at the end of the row. The mark editor is shorter. Clip windows show their buttons only while you point at them.
- Clip windows: drag across a region of a PDF page to open it in a floating window; move, zoom (sharp redraw) and open as many as you like, e.g. to keep a patent's drawing next to its description. Windows can be made see-through, and popped out into separate windows that can go on another screen (desktop).
- PDF side cards go in the margin nearer the mark (left or right), not always on the right.
- The mark editor opens in the margin beside the page instead of over the text, narrowing to fit when needed. Drag its header to move it; it reopens there (per device). Double-click the header to go back to the margin.
- The annotation list and the search panel can be dragged by their header and resized by their corner, and reopen where you left them.
- Search the text of a PDF: a magnifier button (and a command) opens a search panel with results and their context, grouped under the PDF's chapters (outline) and with a scrollable page preview on hover; matches are highlighted on the pages, Enter / Shift+Enter step through them. Matching ignores case, full-width forms and line breaks.
- Fixed: annotations could stay invisible on a PDF's first pages until it was reopened.
- Fixed: annotation callouts in exported notes take the mark's color again in current Obsidian versions. New notes no longer repeat their file name as a heading.
- Highlights made with the text tool fit Latin letters more closely.
- Ink that arrives from another device for a PDF that is open, and had none yet, now appears right away.
- The canvas toolbar now reliably stays at the top of the note while the canvas is on screen.

## 0.1.0 — 2026-12-15

First public preview.

### Handwriting canvases

- Canvases in any note through an `inkwell` code block, in Reading view and Live Preview, with a floating toolbar, full screen, resizable height and "extend canvas".
- Pressure-sensitive ink with five pen types (gel, fountain, ballpoint, pencil, brush) and a highlighter that stays under the ink.
- Partial or whole-stroke eraser; the stylus eraser end erases too.
- Lasso selection: move, resize, recolor, duplicate, copy, cut, paste, delete.
- Shape recognition: hold the pen still at the end of a stroke to get a clean line, triangle, rectangle, circle or ellipse.
- Text boxes and images, moved and erased like ink.
- Paper templates (blank, lined, grid, dots, Cornell) in three spacings and seven colors.
- Pinch and Ctrl + scroll zoom up to 400%.
- Two-finger tap to undo, three-finger tap to redo.
- Editable color palettes.
- Export a canvas as PNG or vector PDF, or copy it as an image.

### PDF annotation in Obsidian's own PDF reader

- Ink, highlighter and eraser on PDF pages; the PDF file is never changed.
- Text marks in seven styles (highlight, underline, dashed, dotted, strikethrough, box, comment), from a text selection or by dragging the text tool across text.
- A mark editor with style, color, the quoted text, a Note and a Side note.
- Side cards in the margin on hover, or page-side tabs when the margin has no room.
- A searchable list of every annotation.
- Export annotations to a Markdown note that can be updated later without losing what you wrote in it, with links that jump back to each mark.
- Writable margins around pages, and blank pages between them.
- Export a copy of the PDF with ink and marks drawn in as vectors.

### Storage and sync

- Every canvas and every PDF's ink is a JSON file in the vault; each save merges with the file on disk.
- Unreadable files are never overwritten; ink is saved to a `*.recovered-*.json` file instead.
- Choose where canvases, PDF ink and annotation notes are saved; PDF ink follows its PDF when renamed.
- English and Simplified Chinese interface.
