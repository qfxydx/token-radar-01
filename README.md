[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/qfxydx/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/qfxydx/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Launch Radar

A Bloomberg-terminal-style board ranking the 178 pre-token DeFi protocols most
likely to launch a token, by what each launch would be worth in dollars — with
a costed farm plan for every row.

**Top pick: Steakhouse Financial — $47.2M implied launch value.**
Runner-ups: Veda ($38.2M), Gauntlet ($37.0M), USDD ($25.0M), Upshift ($21.9M).

## View it

- `screenshots/1-board.png` — the full board (Top 10 strip + table)
- `screenshots/2-detail.png` — the detail view of the #1 protocol
- `screenshots/3-filtered.png` — the preset filtered view (top category, top chain, FARM)
- Or serve the generated output and open it: `python3 -m http.server -d out` → `dashboard/index.html`

The page is static and renders with no network: `index.html` + `app.css` + `app.js`
read `data.js`, which `main.ts` writes beside the page.

## Reproduce it

Node 22.18 or later, nothing to install (standard library only).

The sealed snapshot is not shipped in this repository: at grade time it is
mounted at `/input/snapshot.json` (which is also `main.ts`'s default), and for
a local run you point `--input` at the competition kit's copy.

```sh
# 1. Generate the board from the sealed snapshot
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

# 2. Run the 9-point self-test
node lib/validate.ts --out out --kit ../token-radar-01-kit

# 3. Take the three screenshots (1440x900, headless Chromium)
node scripts/screenshots.mjs --out $PWD/out
#    then re-run step 1 so the dossier is built from the real screenshots
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```

Two runs of `main.ts` on the same snapshot write byte-identical output
(`board.json`, `data.js`, `dossier.json`).

## Method

All figures are derived from the sealed DefiLlama snapshot of 2026-11-14
(758 protocols, 40 on the house watchlist). Nothing comes from a live API.

**Board (178 rows).** The 40 house-watchlist protocols, plus every protocol that
records no token, passes the house's own exclusion rule (no version marker, no
wrapped/staked/bridged category or name, no exchange prefix), and sits below
the $50M floor. Protocols at or above the floor that pass the name/category
checks but are *not* on the house watchlist are left out: the house excluded
them with `parentProtocol`, which the snapshot does not carry, and several are
visibly wrapped or bridged products. The full exclusion log is in
`board.json`'s `meta.excluded`.

**Implied launch value.** For each row:

```
ln(mcap) ~ b0 + b_tvl·ln(TVL) + b_chains·ln(chains) + b_mom·momentum
V_launch = exp(prediction)
impliedValue = round(V_launch × P(token))
```

- The ridge is fitted on the 101 live-token protocols (closed-form OLS,
  lambda = 1.0 on the slopes, intercept unpenalised). Market cap grows
  sub-linearly with TVL (fitted slope ≈ 0.46), so the old linear TVL^1.0
  scaling and its hardcoded tier discounts are gone.
- `momentum`: the 7-day TVL change as a fraction, clamped to ±0.30.
- No category term: a category residual was tested in 2-fold CV and
  dropped because it degraded out-of-sample Spearman ρ (0.3018 → 0.2133).
- `P(token)`: the smoothed launch rate of the protocol's (category, TVL tier)
  bucket among protocols tracked over 180 days (k = 8 toward the global
  rate), rescaled across buckets to [0.10, 0.85], then multiplied by a
  maturity factor (under 180 days ×0.60, over 3 years with no token ×0.75).

**Validation (2-fold held-out test, n = 101 live-token protocols).**
MdAPE 86.81%, Spearman ρ 0.3018, within-2× hit rate 26.73%.
These are honest out-of-sample numbers: the CV log-residual band is
P25 −1.42 to P75 +1.34, so point estimates carry wide intervals — the board
shows the interval per row (implied value × exp(P25–P75 log-residual band))
and ranks by expected value. The dashboard says so in the header badge.

**Farm plans.** One template per category group, generated — never
hand-written per protocol. Each step names the action, the chain, the minutes,
the gas cost and the proof. Economics assume a retail farmer with $1,500 of
capital, a 5% airdrop pool, an 8× activity multiplier on the capital share
(capped at 0.5% of the pool), gas priced by chain (Ethereum $6, EVM L2s
$0.05, Solana/Sui/Aptos/Near $0.01, everything else $0.25) plus $5 of
slippage, and 3 hours of weekly check-ins. Verdict: **FARM** (43 rows) when
net EV is at least $25/hour and launch odds at least 0.40; **WATCH** (100)
when net EV is at least $0 and odds at least 0.15; **SKIP** (35) otherwise.

## Layout

```
├── LICENSE                  # MIT
├── package.json             # "type": "module", zero runtime deps
├── main.ts                  # Node 22 entrypoint (--input, MAKEFUN_OUTPUT_DIR)
├── lib/
│   ├── filter.ts            # house-rule watchlist filter + integrity counts
│   ├── model.ts             # log-log ridge, token odds, 2-fold CV, board build
│   ├── farm.ts              # farm plan templates + economics + verdicts
│   └── validate.ts          # 9-point self-test
├── vendor/
│   └── makefun-board.ts     # unmodified from the competition kit
├── dashboard/
│   ├── index.html           # static page, zero network
│   ├── app.css              # terminal theme, system fonts only
│   └── app.js               # board, filters, hash-routed detail view
├── screenshots/             # 1-board.png, 2-detail.png, 3-filtered.png
├── scripts/
│   └── screenshots.mjs      # headless-Chromium capture of the three views
└── .github/workflows/ci.yml # build + self-test + determinism check
```

`main.ts` writes `board.json`, `data.js` and `dossier.json` (via
`vendor/makefun-board.ts`, text cap 65,536 bytes) into the output directory,
and copies `dashboard/` and `screenshots/` there. The dossier is byte for
byte what `buildDossier` writes from that output.
