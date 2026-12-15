// Copies the three release files into dist/inkwell-notes/ and prints their SHA-256.
// Uses only Node built-ins (no Compress-Archive / Get-FileHash).
// Run `npm run build` first.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILES = ["main.js", "manifest.json", "styles.css"];
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const outDir = join("dist", manifest.id);

for (const f of FILES) {
	if (!existsSync(f)) {
		console.error(`Missing ${f}. Run "npm run build" first.`);
		process.exit(1);
	}
}

mkdirSync(outDir, { recursive: true });
const lines = [];
for (const f of FILES) {
	copyFileSync(f, join(outDir, f));
	const hash = createHash("sha256").update(readFileSync(join(outDir, f))).digest("hex").toUpperCase();
	lines.push(`${hash}  ${f}`);
}
writeFileSync(join(outDir, "SHA256SUMS.txt"), lines.join("\n") + "\n");

console.log(`Packaged ${manifest.name} ${manifest.version} into ${outDir}`);
for (const l of lines) console.log("  " + l);
