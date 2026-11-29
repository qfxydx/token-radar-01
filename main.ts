// main.ts — Token Launch Radar entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, scores every pre-token protocol with the model
// in lib/model.ts, attaches a farm plan to each row with lib/farm.ts, writes
// the ranked board to <output>/board.json and the dashboard's data to
// <output>/data.js, copies this repository's dashboard/ and screenshots/ to
// <output>, and writes <output>/dossier.json with the vendored make.fun
// library. Deterministic: the same snapshot always writes the same bytes.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWatchlist, parseSnapshot } from './lib/filter.ts';
import { attachFarmPlans } from './lib/farm.ts';
import { boardIssue, buildValuation } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

function hasNonFinite(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) return value.some(hasNonFinite);
  if (typeof value === 'object' && value !== null) return Object.values(value as Record<string, unknown>).some(hasNonFinite);
  return false;
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const watchlist = buildWatchlist(snapshot);
const { rows: valuationRows, validation } = buildValuation(snapshot, watchlist);
const board = attachFarmPlans(valuationRows);

const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

const meta = {
  generatedAt: snapshot.as_of,
  snapshotProtocolCount: snapshot.protocols.length,
  snapshotSource: snapshot.source,
  floorUsd: snapshot.floor_usd,
  integrity: watchlist.integrity,
  validation,
  methodology: {
    multiple: 'global log-log ridge: ln(mcap) ~ ln(TVL) + ln(chains) + momentum (lambda=1.0), no category term; V_launch = exp(prediction); row intervals from CV P25-P75 log-residual bands',
    odds: 'smoothed (category, TVL tier) launch rate (k=8), rescaled to [0.10, 0.85], maturity-adjusted',
    farm: 'retail $1,500 capital, 5% airdrop pool, 8x activity multiplier, gas priced by chain (ETH $6, L2 $0.05, SOL/SUI $0.01)',
    board: '40 house-watchlist protocols plus every house-rule-passing protocol below the $50M floor; above-floor non-watchlist protocols excluded as suspected parent-protocol products',
  },
  excluded: watchlist.excluded,
};

const output = { meta, rows: board };
if (hasNonFinite(output)) {
  process.stderr.write('token radar: a non-finite number reached the board; refusing to write it\n');
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify(output)}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR = ${JSON.stringify(output)};\n`);

/** Copy one directory's top-level regular files into `to`, skipping dot names. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashCopied = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
for (const required of ['index.html', 'app.css', 'app.js']) {
  if (!dashCopied.includes(required)) {
    process.stderr.write(`token radar: dashboard/ is missing ${required}: the page cannot render\n`);
    process.exit(1);
  }
}
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

const verdicts = { FARM: 0, WATCH: 0, SKIP: 0 };
for (const row of board) verdicts[row.farmVerdict] += 1;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${verdicts.FARM} FARM, ${verdicts.WATCH} WATCH, ${verdicts.SKIP} SKIP)\n` +
    `token radar: validation MdAPE ${validation.mdapePct}% | Spearman rho ${validation.spearmanRho} | within-2x ${validation.within2xPct}% (n=${validation.calibrationSampleSize})\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
