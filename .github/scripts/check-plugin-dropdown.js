// Checks that the plugin dropdown in the plugin bug report template lists
// exactly the plugins that ship with SquadJS (the plugins in config.json).
// Usage: node .github/scripts/check-plugin-dropdown.js
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEMPLATE = '.github/ISSUE_TEMPLATE/2-plugin-bug-report.yml';
const OTHER = 'Other / not listed';

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const expected = config.plugins.map((p) => p.plugin).sort();

// Collect the options of the dropdown whose id is "plugin".
const lines = fs.readFileSync(path.join(ROOT, TEMPLATE), 'utf8').split(/\r?\n/);
const start = lines.findIndex((l) => l.trim() === 'id: plugin');
if (start === -1) {
  console.error(`No dropdown with "id: plugin" found in ${TEMPLATE}.`);
  process.exit(1);
}
const listed = [];
let inOptions = false;
for (const line of lines.slice(start + 1)) {
  if (/^\s*options:\s*$/.test(line)) {
    inOptions = true;
    continue;
  }
  if (!inOptions) continue;
  const match = line.match(/^\s+-\s+(.+?)\s*$/);
  if (!match) break;
  listed.push(match[1]);
}

const options = listed.filter((o) => o !== OTHER);
const missing = expected.filter((p) => !options.includes(p));
const extra = options.filter((p) => !expected.includes(p));
const duplicates = listed.filter((o, i) => listed.indexOf(o) !== i);
const unsorted = options.join() !== [...options].sort().join();

if (missing.length || extra.length || duplicates.length || unsorted || !listed.includes(OTHER)) {
  console.error(`The plugin dropdown in ${TEMPLATE} is out of date.`);
  if (missing.length) console.error(`  Missing: ${missing.join(', ')}`);
  if (extra.length) console.error(`  Not a bundled plugin: ${extra.join(', ')}`);
  if (duplicates.length) console.error(`  Listed more than once: ${duplicates.join(', ')}`);
  if (unsorted) console.error('  Options are not in alphabetical order.');
  if (!listed.includes(OTHER)) console.error(`  The "${OTHER}" option is missing.`);
  process.exit(1);
}

console.log(`Plugin dropdown lists all ${expected.length} bundled plugins.`);
