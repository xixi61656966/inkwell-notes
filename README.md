# Inkwell for Obsidian

[![CI](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml/badge.svg)](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xixi61656966/inkwell-notes?include_prereleases&sort=semver)](https://github.com/xixi61656966/inkwell-notes/releases)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

[中文说明](README.zh-CN.md) · [Feature overview (PDF, Chinese)](docs/Inkwell%20功能介绍.pdf) · [Changelog](CHANGELOG.md)

Handwriting for [Obsidian](https://obsidian.md): pressure-sensitive canvases inside your Markdown notes, and ink and text highlights right in Obsidian's own PDF reader. Everything is stored as plain JSON in your vault, made to sync between a desktop and an Android tablet.

> **Status: early preview (0.1.0).** The author uses it on desktop. It is unit tested, but it has not had a full test pass on real devices yet; see [Verification status](#verification-status). Bug reports are very welcome.

## Highlights

- **Write in any note**: a canvas lives in a fenced `inkwell` code block, in Reading view and Live Preview.
- **Annotate PDFs where you read them**: write, highlight and comment inside Obsidian's PDF reader. The PDF file is never changed.
- **Pen writes, finger scrolls**: stylus and mouse draw, a finger scrolls, a resting palm is ignored.
- **Five pen types**, a highlighter that stays under your ink, a partial eraser, lasso, shape recognition, text boxes, images, paper templates and pinch zoom.
- **Annotations become notes**: export a PDF's highlights and notes to a Markdown note, and update it later without losing what you wrote there.
- **Sync-friendly**: every stroke has an id, and saves merge with the file on disk instead of overwriting it.
- **Private**: Inkwell makes no network requests. Your ink stays in your vault.

## Handwriting canvases

- A floating toolbar that stays at the top of the note while you scroll a tall canvas: pen, highlighter, eraser, color, thickness, undo, redo, clear and full screen.
- Pressure-sensitive pen and a see-through highlighter that sits underneath your ink. Each keeps its own color and thickness (five presets each).
- **Five pens**: gel (the default), fountain (thick and thin by direction, like an italic nib), ballpoint (even width), pencil (with a fine grain) and brush (hairline to broad with pressure). Pick one in the pen's thickness popover.
- **Partial eraser**: erases only what it passes over and keeps the rest of the stroke; switch to whole-stroke erasing and pick one of four sizes in the eraser's popover. The eraser end or button of a stylus erases too.
- **Lasso**: circle strokes to select them, then drag to move, drag the corner handle to resize, or use the bar to recolor, duplicate, copy, cut or delete. Tap empty space to paste. Works on canvases and PDFs.
- **Shape recognition**: pause the pen for half a second at the end of a stroke and it becomes a clean straight line (snapped horizontal, vertical or 45° when close), triangle, rectangle, circle or ellipse. Can be turned off in settings.
- **Text boxes**: with the text box tool (the "T" icon), tap to type; tap a text box to edit it. Pick its color and font size in the toolbar. Clearing the text removes the box. Chinese, Japanese and Korean text wraps between characters.
- **Images**: the picture button inserts an image from the vault or uploads one from the device (saved with the note's attachments). It lands selected, so you can move or resize it right away.
- **Paper**: blank, lined, grid, dots or Cornell paper in three spacings and seven colors (including a dark board), per canvas, from the paper button under the canvas. Any choice can become the default for new canvases.
- **Zoom**: pinch with two fingers, or Ctrl + scroll on desktop, to zoom a canvas up to 400%. One finger pans. Tap the percentage to go back to 100%. Zoom is not saved.
- **Finger taps**: tap with two fingers to undo, three fingers to redo (can be turned off in settings).
- **Colors**: ten colors plus one that follows the theme's text color. In any color picker, **+** makes a new color and keeps it; the pencil button lets you remove colors. Pens and text boxes share one palette; PDF highlights and the highlighter share another.
- **Export a canvas** (share button under it): save it as a PNG image or a vector PDF in the note's attachment folder, or copy it as an image.
- Clearing the canvas takes two taps and can be undone. Text boxes, images and ink are moved, erased, undone, synced and exported the same way.

## PDF annotation

Just open a PDF as usual. Inkwell adds a floating toolbar at the bottom of Obsidian's PDF reader; the reader keeps doing everything else (scrolling, zooming, search, links, its own toolbar).

- **Read** (the arrow, selected by default) leaves the page alone. Select text with the mouse as usual, and a small menu appears next to it: pick one of the four annotation colors to mark it at once, **Note** to mark it and write a note, or **Copy**.
- **Pen, highlighter, eraser** write on the page, as on a canvas. Undo and redo work across pages. A finger still scrolls while you write with a stylus.
- **Text tool**: drag across text with the stylus (or mouse) to mark it — handy on tablets, where native text selection is awkward with a pen.
- Marks come in seven styles (highlight, underline, dashed, dotted, strikethrough, box, comment); pick the style with the button next to the color.
- Click or tap a mark to edit it: style, color, the quoted text, a **Note** and a **Side note**, copy the text or a quote with a page link, delete. A whole editing session is one undo step.
- **Side cards**: hover or edit a mark and its card (quote, note, side note) appears in the margin beside the page, sized to the room the margin has and never on top of the page. Where there is no room (or a note is too long), marks show a small tab in their color on the side of the page instead; click it to read and edit.
- The **list** button shows every annotation in the PDF with search; click one to jump to it.
- **Export to note** (in the list, the command palette, or right-click a PDF in the file list): writes every highlight with its quote, Note and Side note into a Markdown note `<name> annotations.md` next to the PDF (or where Obsidian puts new notes; see settings). Annotations are grouped under page headings that link to the page, each callout takes its mark's color, and **Open in PDF** jumps straight to that mark. Export again at any time to update the note: whatever you wrote below an annotation or a page heading stays with it, and text under an annotation you deleted from the PDF moves to a "Deleted annotations" section instead of being lost. The note finds its PDF through its `inkwell-pdf` property, so you can rename or move the note.
- **Writable margins** (frame button, remembered per PDF): every page gets room to write around it — half a page on each side, a quarter page above and below. Turning margins off hides that ink; it is not deleted.
- **Blank pages** (page-plus button): insert a blank handwriting page after the current page. Remove it with the × in its corner (two taps). The PDF file itself is never changed.
- **Export** (download button): writes `<name> (Inkwell).pdf` next to the PDF — a copy with your ink and text marks drawn in as vectors (text stays selectable, highlights keep the printed text crisp), blank pages included, and pages enlarged to show ink in the margins when margins are on. The original PDF is not touched.
- The pencil button in the reader's tab header (or the command **Show or hide Inkwell on this PDF**) hides the toolbar and ink, for plain reading.
- Ink blends like a real marker on white paper. With Obsidian's themed (dark) PDF pages, ink keeps the theme's colors.

Inkwell relies on the page structure of Obsidian's PDF reader, which has no public plugin API. A future Obsidian update may require an Inkwell update.

## Installation

Inkwell is not in the Obsidian community plugin directory yet.

### With BRAT (easiest)

1. Install and enable the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
2. In BRAT's settings choose **Add beta plugin** and enter `xixi61656966/inkwell-notes`.
3. Enable **Inkwell** in **Settings → Community plugins**. BRAT keeps it up to date.

### From a release

1. Download `main.js`, `manifest.json` and `styles.css` from the latest [GitHub release](https://github.com/xixi61656966/inkwell-notes/releases).
2. Create the folder `<your vault>/.obsidian/plugins/inkwell-notes/` and put the three files in it.
3. In Obsidian, open **Settings → Community plugins**, turn off Restricted mode if needed, reload the list and enable **Inkwell**.

On Android, put the files in the same folder inside the vault, or let your sync tool copy the `.obsidian/plugins/inkwell-notes/` folder over.

## Getting started

1. Add a canvas in any of these ways:
   - Click the **pencil button** at the top right of a note. It inserts a canvas at the cursor, or at the end of the note in Reading view.
   - Click the **pencil icon** in the left sidebar (ribbon). Its menu inserts a canvas into the current note or creates a new handwriting note.
   - Right-click (long-press on a tablet) in the editor and pick **Insert handwriting canvas**.
   - Use the command palette if you prefer: **Insert handwriting canvas** / **New handwriting note**.
2. This creates `Inkwell/ink-<date>-<time>-<id>.json` and inserts:

   ````markdown
   ```inkwell
   file: Inkwell/ink-20261214-101500-ab12.json
   ```
   ````

3. Write on the canvas. Changes save automatically about a second after you stop.
4. Change the size:
   - Drag the **bar under the canvas** up or down to set the height. It never cuts off existing ink.
   - **Extend canvas** (bottom right) adds a page's worth of space in one click.
   - The **full screen** button (top right) gives the canvas the whole window. Press it again or `Esc` to go back.

You can embed the same canvas in more than one note. Every copy stays in sync.

For PDFs, just open one: the toolbar appears at the bottom of the reader.

## Where files are saved

- New canvas files go to the `Inkwell` folder. **Settings → Where new canvases are saved → Same as attachments** puts them where Obsidian puts the note's attachments instead.
- PDF ink goes to `Inkwell/PDF/<name>-<id>.json`. **Where PDF ink is saved → Same as attachments** keeps it in the PDF's attachment folder instead, and moves existing ink files there. Ink follows the PDF when you rename or move it inside Obsidian.
- Annotation notes are created next to the PDF, or in Obsidian's default location for new notes (**Where new annotation notes go**).
- Inkwell never overwrites a canvas file it cannot read. Your ink is written to a `*.recovered-*.json` file next to it instead.

The interface is in English and Simplified Chinese. By default it follows Obsidian's language; you can pick one in settings.

## Syncing between devices

- Sync the whole vault, including the canvas folder (default `Inkwell/`), with any file-sync tool (Syncthing, Obsidian Sync, a cloud drive, etc.).
- Two devices can both write offline. When the files meet, Inkwell merges them the next time either device saves the canvas. An open canvas reloads by itself when the file changes on disk.
- Inkwell can only merge versions it gets to see. If your sync tool silently replaces a canvas file with another device's copy while that canvas is not open anywhere, the strokes that existed only in the replaced copy are lost. Let each device finish syncing before you write on the other one.
- Some sync tools create conflict copies (for example `*.sync-conflict-*.json`) instead of replacing the file. Inkwell does not merge those automatically yet. You can open the canvas, then copy the strokes over by hand or delete the copy once you have checked it.

## File format

```jsonc
{
  "format": "inkwell",
  "version": 1,
  "width": 1000,          // logical width; the canvas scales to the note width
  "height": 1000,
  "heightChangedAt": 1765700000000, // last resize; the newest one wins when devices merge
  "deleted": ["…ids of erased strokes…"],
  "strokes": [
    { "id": "…", "color": "auto", "width": 3, "points": [x, y, pressure, x, y, pressure, …], "createdAt": 1765700000000 }
  ]
}
```

Strokes are written one per line so that diffs and conflict files stay readable. PDF ink files use the same stroke format, per page, with coordinates in PDF points.

## Verification status

| Area | Status |
| --- | --- |
| Unit tests (model, merge, undo/redo, input routing, hit testing, annotation notes) | Automated |
| TypeScript check and production build | Automated in CI |
| Desktop Obsidian | Used by the author; no full test pass yet |
| Android tablet: stylus writing, finger scrolling, palm rejection | Pending manual check |
| Sync between desktop and tablet | Pending manual check |

## Contributing

Bug reports, ideas and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). When reporting a bug, please include your Obsidian version, device and pen, since handwriting behaves differently on every one.

Development needs Node.js 18 or newer:

```powershell
npm install
npm test           # unit tests (vitest)
npm run build      # type check + production bundle -> main.js
npm run dev        # rebuild on change
npm run install-to -- "D:\Path\To\Vault"   # copy the 3 files into a vault for testing
```

## License

[PolyForm Noncommercial License 1.0.0](LICENSE). You may use, modify and share Inkwell for any noncommercial purpose. Commercial use needs a separate license from the author. This is a source-available license, not an OSI-approved open-source license.

The release bundles pdf-lib and its dependencies (MIT, Zlib, 0BSD) for PDF export; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Inkwell is an independent project and is not affiliated with Obsidian or with other handwriting plugins.
