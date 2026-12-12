// Launchline entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, fits the radar in lib/model.ts, and writes the
// four things the gate reads: board.json, data.js for the page, the copied
// dashboard/ and screenshots/, and dossier.json built with the vendored
// make.fun library, last, so its bytes match a rebuild from /output.
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));

function flag(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && args[at + 1] !== undefined) return args[at + 1]!;
  const joined = args.find((a) => a.startsWith(`--${name}=`));
  return joined === undefined ? fallback : joined.slice(name.length + 3);
}

const input = flag('input', '/input');
const snapshotPath = input.endsWith('.json') ? input : join(input, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  process.stderr.write(`launchline: no snapshot at ${snapshotPath}\n`);
  process.exit(2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`launchline: refusing to write a board the gate rejects: ${issue}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

function copyDirectory(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashboardFiles = copyDirectory(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'));
const screenshots = copyDirectory(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'));
if (dashboardFiles.length < 3) {
  process.stderr.write(`launchline: dashboard/ holds ${dashboardFiles.length} files, needs index.html, a .css and a .js\n`);
  process.exit(1);
}
if (screenshots.length < 3 || screenshots.length > 4) {
  process.stderr.write(`launchline: screenshots/ holds ${screenshots.length} images, needs 3 to 4\n`);
  process.exit(1);
}

writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `launchline: ${radar.totals.protocols} protocols = ${radar.totals.ranked} ranked + ${radar.totals.live} token recorded + ${radar.totals.aside} set aside\n` +
    `launchline: value terms kept [${radar.valueEvidence.keptTerms.join('; ')}], LOO miss x${radar.valueEvidence.looMiss.toFixed(2)}, walk-forward x${radar.valueEvidence.wfMiss.toFixed(2)}\n` +
    `launchline: odds terms kept [${radar.oddsEvidence.keptTerms.join('; ')}], Brier ${radar.oddsEvidence.foldBrier.toFixed(3)}, AUC ${radar.oddsEvidence.foldAuc.toFixed(3)}\n` +
    `launchline: verdicts ${JSON.stringify(radar.verdictCounts)}, checksum ${radar.checksum}, wrote board.json, data.js, dashboard (${dashboardFiles.length} files), screenshots (${screenshots.length}), dossier.json\n`,
);
