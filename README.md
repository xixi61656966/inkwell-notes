# Inkwell

**Handwriting in your [Obsidian](https://obsidian.md) notes, and on your PDFs.**

[中文](README.zh-CN.md) · [Install](#install) · [Full guide](docs/guide.md) · [Changelog](CHANGELOG.md)

[![CI](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml/badge.svg)](https://github.com/xixi61656966/inkwell-notes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xixi61656966/inkwell-notes?include_prereleases&sort=semver)](https://github.com/xixi61656966/inkwell-notes/releases)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

![A handwritten page in an Obsidian note: a title, three points, a highlighted formula and a sketch of light passing through a lens](docs/images/en/canvas.webp)

Write with a stylus or a mouse, right inside a note. Open a PDF and mark it up in Obsidian's own reader. Your ink is stored as plain files in your vault and never leaves it: Inkwell makes no network requests.

## Keep a figure next to the text that explains it

Drag across a drawing, a table or a formula, and it floats beside the page while you read on. Open as many as you like, zoom them, make them see-through, or pop them out onto a second screen.

![Dragging across a figure on page 3 of a PDF, which then floats beside the text on page 1](docs/images/en/clip.gif)

## Mark up PDFs where you read them

Highlight, underline, circle, write in the margin, add notes. Point at a mark to see its card; open the list to see them all. **The PDF file itself is never changed.**

![A PDF in Obsidian with highlights, handwriting in the margin, a note card on the left and the list of annotations on the right](docs/images/en/pdf.webp)

## Find it without opening every hit

Search results are grouped under the PDF's own chapters. Rest the pointer on one to see that part of the page.

![Search results grouped by chapter, with a preview of the page next to them](docs/images/en/search.webp)

## Turn annotations into a note

**Export** in the annotation list writes every highlight and comment into a Markdown note, with links back to the exact spot. Export again later: what you added to the note yourself stays.

![A PDF on the left and, on the right, the note exported from its annotations in matching colors](docs/images/en/notes.webp)

## Notes you can draw in

Five kinds of pen, a highlighter that stays under your ink, a partial eraser, a lasso, text boxes and images, on plain, lined, squared, dotted or Cornell paper. Pause at the end of a stroke and a rough shape becomes a clean one.

![Writing the title of a note by hand and sketching a lens on a dotted canvas in Obsidian](docs/images/en/write.gif)

It follows your light or dark theme, speaks English and Simplified Chinese, and merges instead of overwriting when two devices edit the same page.

## Install

Inkwell is not in Obsidian's community plugin list yet. The easiest way is BRAT:

1. Install and enable [BRAT](https://github.com/TfTHacker/obsidian42-brat).
2. In BRAT's settings choose **Add beta plugin** and enter `xixi61656966/inkwell-notes`.
3. Enable **Inkwell** in **Settings → Community plugins**.

Then click the pencil button at the top right of a note, or just open a PDF.

<details>
<summary>Install by hand</summary>

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/xixi61656966/inkwell-notes/releases).
2. Put the three files in `<your vault>/.obsidian/plugins/inkwell-notes/`.
3. In **Settings → Community plugins**, turn off Restricted mode if needed, reload the list and enable **Inkwell**.

On Android, put the files in the same folder inside the vault, or let your sync tool copy it over.

</details>

## Good to know

- **Early preview.** Its author uses Inkwell on Windows, and it is covered by unit tests. Writing with a stylus on an Android tablet, and syncing between devices, still need testing on more hardware. [Tell me how it goes](https://github.com/xixi61656966/inkwell-notes/issues) on yours.
- Inkwell works inside Obsidian's own PDF reader, which has no official plugin interface, so a future Obsidian update may need an Inkwell update.
- Scanned PDFs without a text layer can be written on, but not searched.

Every tool, setting and file location is described in the [full guide](docs/guide.md).

## Contributing

Bug reports, ideas and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). For handwriting bugs, please mention your Obsidian version, device and pen.

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use, change and share for any noncommercial purpose; commercial use needs a separate license from the author. This is a source-available license, not an OSI-approved open-source one.

The PDF export uses pdf-lib and its dependencies ([notices](THIRD_PARTY_NOTICES.md)). Inkwell is an independent project, not affiliated with Obsidian. The sample PDF in the pictures was made for them.
