# Contributing to Inkwell

Thanks for helping! Bug reports, device test results, ideas and pull requests are all welcome. Issues may be written in English or Chinese (中文也可以).

## Reporting bugs

Handwriting depends heavily on the device, so please include:

- Obsidian version and Inkwell version (Settings → Community plugins)
- Platform and device (for example Windows 11 desktop, Samsung Galaxy Tab S9)
- The pen or input you used (mouse, Wacom tablet, S Pen, finger)
- Whether it is a canvas or a PDF, and the steps to reproduce
- If you sync, which tool (Syncthing, Obsidian Sync, a cloud drive…)

Reports from real devices — especially Android tablets — are the most valuable help right now. Even "it works on device X" is useful.

## Development

Requires Node.js 18 or newer.

```powershell
npm install
npm test        # unit tests (vitest)
npm run build   # type check + production bundle -> main.js
npm run dev     # rebuild on change
npm run install-to -- "D:\Path\To\Vault"   # copy main.js, manifest.json and styles.css into a test vault
```

Please test in a separate vault, not in the one with your real notes.

### Layout

- `src/` has pure modules with no Obsidian import (`model`, `pdfModel`, `history`, `input`, `geometry`, `marks`, `annotationNote`, `i18n`, …). Their tests live in `test/`. Put logic here whenever you can, and add tests for it.
- Obsidian-facing code: `main.ts` (plugin entry), `store.ts` (file IO, merge on save), `ui/InkLayer.ts` (one drawable surface), `ui/InkToolbar.ts`, `InkCanvasView.ts` (the code-block canvas), `PdfAnnotator.ts` (attaches to Obsidian's PDF reader), `ui/MarkUi.ts` (mark editor, side card, list), `annotationExport.ts`, `settings.ts`.
- Obsidian's PDF reader has no public API. Every dependency on its DOM is in the selectors at the top of `PdfAnnotator.ts`; keep it that way.

### Rules that keep users' data safe

- Never write to a user's PDF. PDF ink lives in its own JSON file.
- Never overwrite a canvas file that does not parse; saves always merge with what is on disk.
- Every user-facing string goes through `i18n.ts`, in both English and Chinese.
- Keep `package.json`, `manifest.json` and `versions.json` versions in sync (`npm version` does this).

### Clean-room policy

Inkwell is written from public sources only: the Obsidian API docs and `obsidian.d.ts`, the Pointer Events and Canvas specs, the PDF.js docs, and general knowledge. Please do not copy or adapt code, tests, structure or comments from other handwriting or annotation plugins, even open-source ones. If you used another project as a reference for behavior, say so in the pull request.

## Pull requests

- Keep each pull request to one change, and describe what a user will notice.
- Run `npm test` and `npm run build` before you push; CI runs both.
- Say which devices you actually tried the change on. Unit tests are not a substitute for writing on a real tablet.

## License

Inkwell is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). By submitting a contribution you agree that it is licensed under the same terms.
