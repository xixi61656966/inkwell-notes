# Inkwell (inkwell-notes)

- Obsidian plugin id `inkwell-notes`, display name Inkwell. License: PolyForm Noncommercial 1.0.0.
- Clean-room project. Write it only from public sources: the Obsidian API docs and `obsidian.d.ts`, the Pointer Events and Canvas specs, the PDF.js docs, and general knowledge. Never read or copy code, tests, structure or comments from `E:\Study more\tool\Obsidian-Handwriting-Private` (including its `reference/` folder) or from other handwriting plugins.
- Layout: `src/model.ts` (format + merge), `src/history.ts` (undo/redo), `src/input.ts` (pen/finger routing), `src/geometry.ts`, `src/codeblock.ts` are pure and unit tested in `test/`. `src/store.ts` (vault IO), `src/InkCanvasView.ts` (DOM/canvas), `src/main.ts` and `src/settings.ts` use the Obsidian API.
- Never overwrite a canvas file that does not parse; saves always merge with what is on disk.
- Checks: `npm test`, `npm run build`. Packaging and hashes: `npm run package` (Node only; Windows PowerShell 5.1 `Compress-Archive` / `Get-FileHash` are unreliable on the author's machine).
- Keep `package.json`, `manifest.json` and `versions.json` versions in sync (`npm version` does this).
- Ask the user before pushing to GitHub or making the repository public. Unit tests are not device acceptance; say which devices were really tested.
- Next milestone: PDF annotation in a separate view (PDF.js via Obsidian's `loadPdfJs()`), ink stored in a JSON sidecar, original PDF never modified.
