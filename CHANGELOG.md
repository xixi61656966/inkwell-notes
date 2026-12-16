# Changelog

All notable changes to Inkwell are listed here. Versions follow the plugin's `manifest.json`.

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
