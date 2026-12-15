# Inkwell (inkwell-notes)

- Obsidian plugin id `inkwell-notes`, display name Inkwell. License: PolyForm Noncommercial 1.0.0.
- Clean-room project. Write it only from public sources: the Obsidian API docs and `obsidian.d.ts`, the Pointer Events and Canvas specs, the PDF.js docs, and general knowledge. Never read or copy code, tests, structure or comments from `E:\Study more\tool\Obsidian-Handwriting-Private` (including its `reference/` folder) or from other handwriting plugins.
- Exception (user decision, 2026-12-15): features the user wrote themself in that repo's `src/private/` (e.g. `PdfMarkup.ts`, the PDF annotation feature) may be read for their behavior and interaction design. Reimplement them here; do not copy code, and never read the upstream-derived parts (`src/pdf/`, `src/inline/`, `reference/`).
- Layout: pure, unit-tested modules in `src/` (`model`, `pdfModel`, `history`, `input`, `geometry`, `codeblock`, `palette`, `tools`, `pdfLayout`, `i18n`) with tests in `test/`. Obsidian-facing: `store.ts` (merge-on-save file IO, one codec per file type), `ui/InkLayer.ts` (one drawable surface: rendering + pointer input), `ui/InkToolbar.ts` (floating toolbar, tool/color/width state), `InkCanvasView.ts` (Markdown code-block canvas), `PdfInkView.ts` (PDF view, lazy page rendering via `loadPdfJs()`), `main.ts`, `settings.ts`.
- PDF ink lives in `<folder>/PDF/<name>-<fnv hash of PDF path>.json`, coordinates in PDF points at scale 1; it is renamed with the PDF. Never write to the PDF itself.
- Never overwrite a canvas file that does not parse; saves always merge with what is on disk.
- Checks: `npm test`, `npm run build`. Packaging and hashes: `npm run package` (Node only; Windows PowerShell 5.1 `Compress-Archive` / `Get-FileHash` are unreliable on the author's machine).
- Keep `package.json`, `manifest.json` and `versions.json` versions in sync (`npm version` does this).
- Ask the user before pushing to GitHub or making the repository public. Unit tests are not device acceptance; say which devices were really tested.
- Next milestones: export a PDF with ink flattened in; lasso selection; shapes; text. Real-device (Obsidian desktop, Android tablet) acceptance is done by the user.
