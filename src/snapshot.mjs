// npm run snapshot [-- --notes notes.json] [runId ...]
// Writes out/snapshot/: a static copy of the chosen runs (default: the latest
// finished run per preset) with its images, for sharing without a server or keys.
// notes.json, optional: {"summary": "shown under the title", "notes": {"<preset id>": "shown under that prompt"}}
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, loadConfig, loadDotEnv } from './config.mjs';

loadDotEnv();
const config = loadConfig();
const runsDir = path.join(config.dataDir, 'runs');
const outDir = path.join(ROOT, 'out', 'snapshot');
const args = process.argv.slice(2);
const notesAt = args.indexOf('--notes');
const notesFile = notesAt >= 0 ? args.splice(notesAt, 2)[1] : null;
const extra = notesFile ? JSON.parse(readFileSync(notesFile, 'utf8')) : {};
const ids = args;

const all = existsSync(runsDir) ? readdirSync(runsDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(runsDir, f), 'utf8'))) : [];
const finished = all.filter((r) => Object.values(r.lanes).every((l) => !['queued', 'running'].includes(l.status)));
let chosen;
if (ids.length) chosen = ids.map((id) => all.find((r) => r.id === id) || (() => { throw new Error(`no run ${id}`); })());
else {
  const latest = new Map();
  for (const r of finished.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) latest.set(r.presetId || r.id, r);
  chosen = [...latest.values()].sort((a, b) => {
    const order = config.presets.map((p) => p.id);
    return (order.indexOf(a.presetId) + 1 || 99) - (order.indexOf(b.presetId) + 1 || 99);
  });
}
if (!chosen.length) { console.error('No finished runs to snapshot. Run some prompts first.'); process.exit(1); }

rmSync(outDir, { recursive: true, force: true });
mkdirSync(path.join(outDir, 'img'), { recursive: true });

const strip = ({ headers, usage, startedAt, ...lane }) => lane;
const runs = chosen.map((run) => {
  const lanes = {};
  for (const [id, lane] of Object.entries(run.lanes)) {
    if (lane.configMissing) continue; // a lane that was never set up says nothing to a reader
    const out = strip(lane);
    if (lane.image) {
      const src = lane.image.startsWith('/dream/') ? path.join(config.dreamDir, path.basename(lane.image)) : path.join(config.dataDir, 'images', path.basename(lane.image));
      const name = `${run.id}-${id}${path.extname(src)}`;
      copyFileSync(src, path.join(outDir, 'img', name));
      out.image = `img/${name}`;
    }
    lanes[id] = out;
  }
  return { id: run.id, prompt: run.prompt, presetId: run.presetId, createdAt: run.createdAt, lanes };
});

const snapshot = { config: { presets: config.presets }, runs, ...(extra.summary ? { summary: extra.summary } : {}), ...(extra.notes ? { notes: extra.notes } : {}), generatedAt: new Date().toISOString() };
writeFileSync(path.join(outDir, 'snapshot.js'), `window.__SNAPSHOT__ = ${JSON.stringify(snapshot)};\n`);
copyFileSync(path.join(ROOT, 'public', 'styles.css'), path.join(outDir, 'styles.css'));
copyFileSync(path.join(ROOT, 'public', 'app.js'), path.join(outDir, 'app.js'));
const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8').replace('<script src="app.js"></script>', '<script src="snapshot.js"></script>\n  <script src="app.js"></script>');
writeFileSync(path.join(outDir, 'index.html'), html);
console.log(`Wrote ${path.relative(ROOT, outDir)}/ with ${runs.length} run(s): ${runs.map((r) => r.presetId || r.id).join(', ')}`);
