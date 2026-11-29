// lib/validate.ts — the 9-point self-test (Neon plan §5).
//
// Run after `node main.ts`:
//   node lib/validate.ts --out out --kit ../token-radar-01-kit
//
// Checks everything that can be checked locally. Two points cannot be
// checked until the repository exists and the entry is submitted (the repo
// being public and created after the competition opened, and the
// transcripts); those print as PENDING with what to check at submit time.
//
// Usage: node lib/validate.ts --out <output dir> --kit <kit dir>
//   --out defaults to the MAKEFUN_OUTPUT_DIR environment variable or /output.
//   --kit defaults to ../token-radar-01-kit (the unpacked competition kit).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from '../vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(here, '..');

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const outDir = arg('out', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const kitDir = arg('kit', join(repoRoot, '..', 'token-radar-01-kit'));

const results: { point: string; ok: boolean | null; detail: string }[] = [];
function check(point: string, ok: boolean | null, detail: string): void {
  results.push({ point, ok, detail });
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function hasNonFinite(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) return value.some(hasNonFinite);
  if (typeof value === 'object' && value !== null) return Object.values(value as Record<string, unknown>).some(hasNonFinite);
  return false;
}

/** PNG or JPEG dimensions, or null when the bytes are neither. */
function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = (bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!;
    const height = (bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!;
    return { width, height };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1]!;
      if (marker === 0xc0 || marker === 0xc2) {
        const height = (bytes[i + 5]! << 8) | bytes[i + 6]!;
        const width = (bytes[i + 7]! << 8) | bytes[i + 8]!;
        return { width, height };
      }
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      i += 2 + len;
    }
  }
  return null;
}

// ---------------------------------------------------------------- 1. board

const boardPath = join(outDir, 'board.json');
if (!existsSync(boardPath)) {
  check('1. board.json', false, 'no board.json in the output directory');
} else {
  const board = JSON.parse(readFileSync(boardPath, 'utf8')) as { meta?: unknown; rows?: unknown };
  const rows = board.rows as Record<string, unknown>[];
  const problems: string[] = [];
  if (!Array.isArray(rows)) problems.push('rows is not an array');
  else {
    if (rows.length < 100 || rows.length > 4000) problems.push(`${rows.length} rows`);
    if (hasNonFinite(board)) problems.push('a NaN or Infinity is in the JSON');
    const slugs = new Set<string>();
    for (const row of rows) {
      if (typeof row.slug !== 'string' || slugs.has(row.slug)) problems.push(`bad or duplicate slug ${String(row.slug)}`);
      slugs.add(row.slug as string);
    }
    const snapshot = JSON.parse(readFileSync(join(kitDir, 'input', 'snapshot.json'), 'utf8')) as { watchlist: string[] };
    for (const slug of snapshot.watchlist) {
      if (!slugs.has(slug)) problems.push(`watchlist slug ${slug} is missing`);
    }
    const ranks = rows.map((r) => r.rank as number).sort((a, b) => a - b);
    for (let i = 0; i < ranks.length; i++) {
      if (ranks[i] !== i + 1) {
        problems.push('ranks are not exactly 1 to N');
        break;
      }
    }
    const byRank = [...rows].sort((a, b) => (a.rank as number) - (b.rank as number));
    for (let i = 1; i < byRank.length; i++) {
      if ((byRank[i]!.implied_value_usd as number) > (byRank[i - 1]!.implied_value_usd as number)) {
        problems.push('implied_value_usd rises with rank');
        break;
      }
    }
    for (const row of rows) {
      const steps = row.farm_steps as unknown;
      if (!Array.isArray(steps) || steps.length < 3 || steps.length > 12) {
        problems.push(`row ${String(row.slug)} has a bad farm_steps array`);
        break;
      }
      const bad = (steps as string[]).find((s) => s.trim().length < 20 || s.trim().length > 600);
      if (bad !== undefined) {
        problems.push(`row ${String(row.slug)} has a farm step outside 20 to 600 characters`);
        break;
      }
    }
    check(
      '1. board.json',
      problems.length === 0,
      problems.length === 0 ? `${rows.length} rows, watchlist covered, ranks 1 to ${rows.length}, farm steps valid` : problems[0]!,
    );
  }
}

// ---------------------------------------------------------------- 2. determinism

const snapshotPath = join(kitDir, 'input', 'snapshot.json');
const tmpA = join(outDir, '.validate-a');
const tmpB = join(outDir, '.validate-b');
try {
  rmSync(tmpA, { recursive: true, force: true });
  rmSync(tmpB, { recursive: true, force: true });
  execFileSync(process.execPath, [join(repoRoot, 'main.ts'), '--input', snapshotPath, '--output', tmpA], { stdio: 'pipe' });
  execFileSync(process.execPath, [join(repoRoot, 'main.ts'), '--input', snapshotPath, '--output', tmpB], { stdio: 'pipe' });
  const files = ['board.json', 'data.js', 'dossier.json'];
  const diff = files.filter((f) => {
    const a = readFileSync(join(tmpA, f));
    const b = readFileSync(join(tmpB, f));
    return !a.equals(b);
  });
  check('2. determinism', diff.length === 0, diff.length === 0 ? 'two runs are byte-identical' : `differs: ${diff.join(', ')}`);
} catch (err) {
  check('2. determinism', false, `a rerun failed: ${(err as Error).message}`);
} finally {
  rmSync(tmpA, { recursive: true, force: true });
  rmSync(tmpB, { recursive: true, force: true });
}

// ---------------------------------------------------------------- 3. dossier

const dossierPath = join(outDir, 'dossier.json');
if (!existsSync(dossierPath)) {
  check('3. dossier.json', false, 'no dossier.json in the output directory');
} else {
  try {
    const rebuilt = buildDossier(outDir, {
      text_max_bytes: 65536,
      screenshots: { max: 4, max_bytes: 524288 },
      dashboard: { max_files: 400, max_bytes: 4194304 },
    });
    const existing = readFileSync(dossierPath);
    const equal = Buffer.from(rebuilt).equals(existing);
    check(
      '3. dossier.json',
      equal && existing.length <= 1_572_864,
      equal ? `${existing.length} bytes, byte-identical to buildDossier` : 'dossier.json differs from what buildDossier writes',
    );
  } catch (err) {
    check('3. dossier.json', false, (err as Error).message);
  }
}

// ---------------------------------------------------------------- 4. dashboard

const dashDir = join(outDir, 'dashboard');
if (!existsSync(dashDir)) {
  check('4. dashboard/', false, 'no dashboard/ in the output directory');
} else {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(dashDir);
  const total = files.reduce((n, f) => n + statSync(f).size, 0);
  const problems: string[] = [];
  if (!files.some((f) => f.endsWith('index.html'))) problems.push('no index.html');
  if (!files.some((f) => f.endsWith('.css'))) problems.push('no .css file');
  if (!files.some((f) => f.endsWith('.js'))) problems.push('no .js file');
  if (files.length > 400) problems.push(`${files.length} files`);
  if (total > 4_194_304) problems.push(`${total} bytes`);
  const httpAttr = /(?:href|src|action|poster)\s*=\s*["']https?:\/\//i;
  const httpCss = /@import\s+["']https?:\/\//i;
  const httpJs = /(?:from\s+["']|import\s*\(\s*["']|require\s*\(\s*["'])https?:\/\//;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    if (f.endsWith('.html') && httpAttr.test(text)) {
      problems.push(`${f} names an http(s) address in an attribute`);
      break;
    }
    if (f.endsWith('.css') && /https?:\/\//.test(text)) {
      problems.push(`${f} names an http(s) address`);
      break;
    }
    if (f.endsWith('.js') && httpJs.test(text)) {
      problems.push(`${f} imports an http(s) address`);
      break;
    }
    if (f.endsWith('.html') && /<style[^>]*>[^<]*https?:\/\//i.test(text)) {
      problems.push(`${f} names an http(s) address in a style block`);
      break;
    }
  }
  check(
    '4. dashboard/',
    problems.length === 0,
    problems.length === 0 ? `${files.length} files, ${total} bytes, no network address` : problems[0]!,
  );
}

// ---------------------------------------------------------------- 5. screenshots

const shotsDir = join(outDir, 'screenshots');
if (!existsSync(shotsDir)) {
  check('5. screenshots/', false, 'no screenshots/ in the output directory');
} else {
  const names = readdirSync(shotsDir).filter((n) => !n.startsWith('.')).sort();
  const problems: string[] = [];
  if (names.length < 3 || names.length > 4) problems.push(`${names.length} images`);
  for (const name of names) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) problems.push(`bad name ${name}`);
    const bytes = readFileSync(join(shotsDir, name));
    if (bytes.length > 524288) problems.push(`${name} is ${bytes.length} bytes, over the 512 KiB cap`);
    const size = imageSize(bytes);
    if (size === null) problems.push(`${name} is not a whole PNG or JPEG`);
    else {
      const long = Math.max(size.width, size.height);
      const short = Math.min(size.width, size.height);
      if (long > 1440) problems.push(`${name} is ${size.width}x${size.height}, long side over 1440`);
      if (short < 800) problems.push(`${name} is ${size.width}x${size.height}, short side under 800`);
    }
  }
  check(
    '5. screenshots/',
    problems.length === 0,
    problems.length === 0 ? `${names.join(', ')}` : problems[0]!,
  );
}

// ---------------------------------------------------------------- 6. vendor

const vendorKit = join(kitDir, 'starter', 'vendor', 'makefun-board.ts');
const vendorRepo = join(repoRoot, 'vendor', 'makefun-board.ts');
if (!existsSync(vendorRepo)) {
  check('6. vendor/makefun-board.ts', false, 'a copy is missing');
} else if (!existsSync(vendorKit)) {
  // No kit copy to compare against in this environment (e.g. GitHub CI runs
  // with --kit . and the repo carries no kit). The comparison is impossible,
  // not failed; run with --kit <kit dir> to verify byte-identity.
  check('6. vendor/makefun-board.ts', null, 'no kit copy here to compare against — run with --kit <kit dir> to verify unmodified');
} else {
  const a = sha256(readFileSync(vendorKit));
  const b = sha256(readFileSync(vendorRepo));
  check('6. vendor/makefun-board.ts', a === b, a === b ? `unmodified (sha256 ${a.slice(0, 12)}…)` : 'the repo copy differs from the kit');
}

// ---------------------------------------------------------------- 7. license

const licensePath = join(repoRoot, 'LICENSE');
if (!existsSync(licensePath)) {
  check('7. LICENSE', false, 'no LICENSE in the repository');
} else {
  const text = readFileSync(licensePath, 'utf8');
  check('7. LICENSE', text.includes('MIT License'), text.includes('MIT License') ? 'MIT License present' : 'not an MIT license');
}

// ---------------------------------------------------------------- 8-9. submit time

check('8. repo public + created after 2026-11-14', null, 'check at submit time: the repository must be public, created after the competition opened, OSI-licensed');
check('9. transcripts', null, 'check at submit time: bundle the sessions that built the entry (main.ts written in at least 2 messages)');

// ---------------------------------------------------------------- report

let failed = 0;
for (const r of results) {
  const mark = r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'PENDING';
  if (r.ok === false) failed++;
  process.stdout.write(`${mark}  ${r.point}: ${r.detail}\n`);
}
if (failed > 0) {
  process.stderr.write(`self-test: ${failed} point(s) failed\n`);
  process.exit(1);
}
process.stdout.write('self-test: all checkable points pass\n');
