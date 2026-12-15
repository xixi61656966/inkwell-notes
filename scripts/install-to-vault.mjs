// Copies main.js, manifest.json and styles.css into <vault>/.obsidian/plugins/<id>/.
// Usage: npm run install-to -- "D:\Path\To\Vault"
// Only these three files are written; data.json (your settings) is left alone.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const vault = process.argv[2];
if (!vault) {
	console.error('Usage: npm run install-to -- "<path to your vault>"');
	process.exit(1);
}
if (!existsSync(join(vault, ".obsidian"))) {
	console.error(`${vault} does not look like an Obsidian vault (no .obsidian folder).`);
	process.exit(1);
}

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const target = join(vault, ".obsidian", "plugins", manifest.id);
mkdirSync(target, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) {
	if (!existsSync(f)) {
		console.error(`Missing ${f}. Run "npm run build" first.`);
		process.exit(1);
	}
	copyFileSync(f, join(target, f));
}
console.log(`Installed ${manifest.name} ${manifest.version} to ${target}`);
console.log("In Obsidian: Settings > Community plugins > reload, then enable Inkwell.");
