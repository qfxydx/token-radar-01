// scripts/screenshots.mjs — capture the three required dashboard views.
//
// Serves the generated output directory over HTTP on localhost, then takes
// three 1440x900 screenshots with headless Chromium:
//   1-board.png    the full board (Top 10 strip + table)
//   2-detail.png   the detail view of the #1 protocol
//   3-filtered.png the preset filtered view (the (category, chain) pair
//                    with the most FARM rows, verdict FARM)
//
// Usage: node scripts/screenshots.mjs [--out <dir>] [--port <port>]
//   --out defaults to ./out (the directory main.ts wrote).
//   The screenshots land in <out>/screenshots/ AND in ./screenshots/
//   (the repository copy main.ts ships), replacing the placeholders.
//   Chromium is found at $CHROME, or in the Playwright cache, or on PATH.
//
// Notes:
//   - Chrome is launched with --timeout, not --virtual-time-budget: the
//     latter hangs on this page with this Chromium build.
//   - Chrome is spawned asynchronously: the static server lives in this
//     same process, so a synchronous child call would block it from ever
//     answering Chrome's requests (blank screenshots).
//   - The gate wants each screenshot at most 512 KiB and the dossier at
//     most 1.5 MiB: three shots near the cap exceed the dossier, so aim
//     for 300-350 KiB each. This script only reports sizes; see README.md
//     for the optimisation step (PIL quantize to 256 colours, flat UI
//     compresses well).

import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(here, '..');

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const outDir = arg('out', join(repoRoot, 'out'));
const port = Number(arg('port', '8931'));

const boardPath = join(outDir, 'board.json');
if (!existsSync(boardPath)) {
  process.stderr.write(`screenshots: no board.json in ${outDir}: run main.ts first\n`);
  process.exit(2);
}
const board = JSON.parse(readFileSync(boardPath, 'utf8'));
const topSlug = board.rows[0].slug;

function findChrome() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const home = process.env.HOME ?? '';
  const candidates = [
    join(home, '.cache', 'ms-playwright', 'chromium-1248', 'chrome-linux64', 'chrome'),
    join(home, '.cache', 'ms-playwright', 'chromium_headless_shell-1248', 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'chrome']) {
    try {
      const found = execFileSync('which', [name], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {
      // not on PATH
    }
  }
  return null;
}

const chrome = findChrome();
if (chrome === null) {
  process.stderr.write('screenshots: no Chromium found: set $CHROME or install one\n');
  process.exit(2);
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

const server = createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('#')[0].split('?')[0]);
  const file = join(outDir, urlPath === '/' ? 'dashboard/index.html' : urlPath);
  if (!file.startsWith(outDir) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const ext = file.slice(file.lastIndexOf('.'));
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

/** Run headless Chrome and resolve when it exits (non-blocking for the server). */
function shoot(url, dest) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      [
        '--headless',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--window-size=1440,900',
        '--timeout=15000',
        `--screenshot=${dest}`,
        url,
      ],
      { stdio: 'ignore' },
    );
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`chrome exited with code ${code}`));
      else resolve();
    });
  });
}

server.listen(port, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${port}`;
  const shots = [
    { name: '1-board.png', url: `${base}/dashboard/index.html` },
    { name: '2-detail.png', url: `${base}/dashboard/index.html#/protocol/${topSlug}` },
    { name: '3-filtered.png', url: `${base}/dashboard/index.html#/filtered` },
  ];
  const outShots = join(outDir, 'screenshots');
  mkdirSync(outShots, { recursive: true });
  const repoShots = join(repoRoot, 'screenshots');
  mkdirSync(repoShots, { recursive: true });
  try {
    for (const shot of shots) {
      const dest = join(outShots, shot.name);
      await shoot(shot.url, dest);
      copyFileSync(dest, join(repoShots, shot.name));
      const size = statSync(dest).size;
      const flag = size > 524288 ? ' OVER THE 512 KiB CAP' : size > 358400 ? ' (optimise toward 300-350 KiB)' : '';
      process.stdout.write(`screenshots: ${shot.name} ${size} bytes${flag}\n`);
    }
  } catch (err) {
    process.stderr.write(`screenshots: ${err.message}\n`);
    process.exitCode = 1;
  } finally {
    server.close();
  }
  process.stdout.write(`screenshots: top protocol is ${topSlug}\n`);
});
