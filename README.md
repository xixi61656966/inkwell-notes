# Inkwell for Obsidian

[中文说明](README.zh-CN.md)

Inkwell adds handwriting canvases to your Markdown notes in [Obsidian](https://obsidian.md). Ink is pressure-sensitive. Each canvas is stored as a JSON file in your vault, so a file-sync tool can carry it between a desktop and an Android tablet.

> **Status: early preview (0.1.0).** The code has unit tests only. It has not been accepted on real devices yet; see [Verification status](#verification-status).

## Features (0.1.0)

- A handwriting canvas inside any note, using a fenced `inkwell` code block. It works in Reading view and Live Preview.
- A floating toolbar that stays at the top of the note while you scroll a tall canvas: pen, highlighter, eraser, color, thickness, undo, redo, clear and full screen.
- Pressure-sensitive pen and a see-through highlighter that sits underneath your ink. Each keeps its own color and thickness (five presets each).
- Ten colors plus one that follows the theme's text color, and a picker for any other color. You can add, remove or change the palette in settings.
- Clearing the canvas takes two taps and can be undone.
- Pen and finger are told apart: the stylus and the mouse write, a finger scrolls the note. A palm resting on the screen while you write is ignored. You can change this in settings so that fingers also draw.
- The eraser end or button of a stylus erases.
- Merge-friendly storage. Each stroke has a unique id, and erased strokes are remembered. When two devices edit the same canvas, each save merges with the file on disk instead of overwriting it.
- English and Simplified Chinese interface. By default it follows Obsidian's language; you can pick one in settings.
- Inkwell never overwrites a canvas file it cannot read. Your ink is written to a `*.recovered-*.json` file next to it instead.

- **PDF annotation**: write on any PDF in your vault with the same tools. The PDF itself is never changed; ink is saved in `Inkwell/PDF/<name>-<id>.json` and follows the PDF when you rename or move it inside Obsidian.

Planned: exporting a PDF with the ink drawn in, lasso selection, shapes, text.

## PDF annotation

Open a PDF in any of these ways:

- In Obsidian's own PDF reader, click the **pencil button** at the top right.
- Right-click (long-press) a PDF in the file explorer and pick **Annotate with Inkwell**.
- Use the left sidebar pencil menu while a PDF is open.

In the Inkwell PDF view:

- Write with the pen, highlighter or eraser, as in a canvas. Undo and redo work across pages.
- **Text annotations**: pick the text tool and drag across text with the pen, mouse or (if enabled) a finger. The mark follows the lines of text. Choose one of seven styles (highlight, underline, dashed, dotted, strikethrough, box, comment) and a color — four annotation colors are offered first — from the toolbar or right after marking.
- Tap a mark to open its editor: change style and color, read the quoted text, write a **Note** and a **Side note**, copy the text or a quote with a link back to the page, or delete it. A whole editing session is one undo step.
- Hovering a mark (or editing it) shows a **side card** in the page margin with the quote and notes, linked to the mark by a thin line.
- The **list** button opens all annotations of the PDF, sorted by page, with search across text, notes, page numbers and styles. Click one to jump to it.
- Scanned pages without real text can be marked with the highlighter instead.
- Ink and highlights blend like real markers, so printed text stays readable. Theme-colored ink is dark on PDF pages even in a dark theme.
- Zoom with the toolbar buttons or Ctrl/Cmd + mouse wheel (trackpad pinch works too). **Fit width** resets the zoom.
- The trash button clears only the page in the middle of the screen (two taps, undoable).
- The book icon in the tab header goes back to Obsidian's PDF reader.
- Only pages near the screen are kept in memory, so long PDFs stay responsive.

## Usage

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

## Installation

Inkwell is not in the Obsidian community plugin directory yet.

### From a release

1. Download `main.js`, `manifest.json` and `styles.css` from the latest [GitHub release](../../releases).
2. Create the folder `<your vault>/.obsidian/plugins/inkwell-notes/` and put the three files in it.
3. In Obsidian, open **Settings → Community plugins**, turn off Restricted mode if needed, reload the list and enable **Inkwell**.

On Android, put the files in the same folder inside the vault, or let your sync tool copy the `.obsidian/plugins/inkwell-notes/` folder over.

### With BRAT

If you use the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin, add this repository's URL as a beta plugin.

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

Strokes are written one per line so that diffs and conflict files stay readable.

## Development

Requires Node.js 18 or newer.

```powershell
npm install
npm test           # unit tests (vitest)
npm run build      # type check + production bundle -> main.js
npm run dev        # rebuild on change
npm run package    # copy release files to dist/inkwell-notes/ and print SHA-256
npm run install-to -- "D:\Path\To\Vault"   # copy the 3 files into a vault for testing
```

To release, run `npm version patch` (this updates `manifest.json` and `versions.json`), then push the commit and the tag. The **Release** workflow builds the plugin and attaches the three files to a draft GitHub release.

## Verification status

| Area | Status |
| --- | --- |
| Unit tests (model, merge, undo/redo, input routing, hit testing) | Automated |
| TypeScript check and production build | Automated in CI |
| Loading and writing in desktop Obsidian | Pending manual check |
| Android tablet: stylus writing, finger scrolling, palm rejection | Pending manual check |
| Sync between desktop and tablet | Pending manual check |

## License

[PolyForm Noncommercial License 1.0.0](LICENSE). You may use, modify and share Inkwell for any noncommercial purpose. Commercial use needs a separate license from the author. This is a source-available license, not an OSI-approved open-source license.

Inkwell is an independent project and is not affiliated with Obsidian or with other handwriting plugins.
