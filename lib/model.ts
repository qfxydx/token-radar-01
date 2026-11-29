// lib/model.ts — the valuation model.
//
// Everything is derived from the sealed snapshot alone. No live API, no
// hardcoded list of names, no randomness, no clock.
//
// Method (Neon review round 2): a global log-log ridge regression on the
// live-token protocols, times the launch odds — no category term.
//
//   ln(mcap) ~ b0 + b_tvl ln(TVL) + b_chains ln(chains) + b_mom * momentum
//   V_launch = exp(prediction)
//   impliedValue = round(V_launch x tokenOdds)
//
// - Ridge: closed-form OLS with lambda = 1.0 on the slopes (the intercept
//   is unpenalised), fitted on the n = 101 live-token protocols. Market
//   cap grows sub-linearly with TVL in DeFi, so the fitted slope replaces
//   the old linear TVL^1.0 scaling and its hardcoded tier discounts.
// - momentum: the 7-day TVL change as a fraction, clamped to +/-0.30.
// - No category residual: an empirical-Bayes category residual in log
//   space (k = 10, zero below 3 peers) was fitted and tested in 2-fold CV
//   in round 1, and dropped in round 2 because it degraded out-of-sample
//   Spearman rho (0.3018 without it, 0.2133 with it). Category still
//   matters through the token-odds buckets and the semantic-cluster
//   comparables table. Dropping a feature the CV proves overfits is the
//   whole point of validating.
// - tokenOdds: the smoothed launch rate of the protocol's (category, TVL
//   tier) bucket among protocols tracked over 180 days (k = 8 toward the
//   global rate), rescaled across buckets to [0.10, 0.85] so the ordering is
//   preserved and the odds span a usable range, then multiplied by a
//   maturity factor (under 180 days x0.60, over 3 years with no token x0.75,
//   unknown age x1.00) and clamped to [0.05, 0.95].
//
// Validation: a deterministic 2-fold split of the calibration set (even/odd
// by slug). Each fold is predicted with parameters fit only on the other
// fold, and the conditional launch value V_launch — never V_launch times
// P(token), because the held-out protocols already have tokens — is
// compared with the protocol's actual market cap. The reported MdAPE,
// Spearman rho and within-2x rate are honest out-of-sample numbers. Row
// intervals are the CV P25-P75 log-residual bands:
//   [impliedValue x exp(q25), impliedValue x exp(q75)].
//
// Measured on the sealed snapshot (2-fold CV, n = 101), after dropping
// the category residual in round 2: MdAPE 86.81%, within-2x 26.73%,
// Spearman rho 0.3018 (up from 0.2133 with gamma, exactly the no-gamma
// value the round-1 diagnostic predicted). The log-residual dispersion is
// about -1.42 to +1.34 (a ~16x P25-P75 band); raw TVL alone scores rho
// 0.3558, so the ridge adds little rank signal on top of size — the
// snapshot's irreducible noise caps the MdAPE gain well short of the
// 55-70% the round-1 review hoped for. The numbers stay 100% honest in
// the header badge.

import type { Protocol, Snapshot, WatchlistResult } from './filter.ts';
import { hasLiveToken } from './filter.ts';

/** One calibration point: a protocol whose token already trades. */
interface CalPoint {
  protocol: Protocol;
  slug: string;
  category: string;
  tvl: number;
  mcap: number;
  multiple: number;
}

export interface ValidationMetadata {
  calibrationSampleSize: number;
  folds: 2;
  spearmanRho: number;
  mdapePct: number;
  within2xPct: number;
  globalMedianMcapTvl: number;
  /** P25 of the pooled out-of-sample log residuals ln(V_launch / mcap). */
  cvLogResidualQ25: number;
  /** P75 of the pooled out-of-sample log residuals ln(V_launch / mcap). */
  cvLogResidualQ75: number;
}

export interface Comparable {
  name: string;
  slug: string;
  category: string;
  tvl: number;
  mcap: number;
  mcapTvl: number;
}

export interface Factors {
  betaIntercept: number;
  betaTvl: number;
  betaChains: number;
  betaMomentum: number;
  momentumFeature: number;
  maturityAdj: number;
}

/** A board row's valuation fields (farm fields are attached by lib/farm.ts). */
export interface ValuationRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  primaryChain: string;
  tvl: number;
  tvlRank: number;
  change7d: number | null;
  ageDays: number;
  impliedValue: number;
  implied_value_usd: number;
  conditionalLaunchValue: number;
  tokenOdds: number;
  impliedMcapTvl: number;
  impliedValueLower: number;
  impliedValueUpper: number;
  factors: Factors;
  tvlQuality: 'high' | 'medium' | 'low';
  comparables: Comparable[];
  onWatchlist: boolean;
}

export interface FarmStep {
  step: number;
  phase: 'Setup' | 'Position' | 'Activity' | 'Retention' | 'Exit';
  action: string;
  chain: string;
  estMinutes: number;
  estCostUsd: number;
  proof: string;
  rationale: string;
}

export interface FarmEconomics {
  estAirdropPoolPct: number;
  estCapitalRequiredUsd: number;
  estGasAndSlippageUsd: number;
  estHoursTotal: number;
  estNetEvPerHourUsd: number;
  expectedAirdropUsd: number;
}

/** A finished board row: valuation + farm plan + the gate's required fields. */
export interface BoardRow extends ValuationRow {
  farmVerdict: 'FARM' | 'WATCH' | 'SKIP';
  farmEconomics: FarmEconomics;
  farmPlan: { steps: FarmStep[]; risks: string[] };
  farm_steps: string[];
}

// ---------------------------------------------------------------- helpers

function median(values: number[]): number {
  const a = [...values].sort((x, y) => x - y);
  const n = a.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2;
}

function percentile(values: number[], q: number): number {
  const a = [...values].sort((x, y) => x - y);
  if (a.length === 0) return 0;
  const i = Math.min(a.length - 1, Math.max(0, Math.floor(q * a.length)));
  return a[i]!;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Whole days between two YYYY-MM-DD dates (UTC). */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function tierOf(tvl: number): string {
  if (tvl < 50_000_000) return 'small';
  if (tvl < 250_000_000) return 'mid';
  if (tvl < 1_000_000_000) return 'large';
  return 'mega';
}

/** The 7-day TVL change as a fraction, clamped to +/-0.30 (null means 0). */
function momentumFeature(change7d: number | null): number {
  if (change7d === null) return 0;
  return clamp(change7d / 100, -0.3, 0.3);
}

function maturityAdj(ageDays: number): number {
  if (ageDays < 0) return 1.0;
  if (ageDays < 180) return 0.6;
  if (ageDays > 1095) return 0.75;
  return 1.0;
}

function ageOf(p: Protocol, asOf: string): number {
  if (p.listed_at === null) return -1;
  return daysBetween(p.listed_at, asOf);
}

function ranksOf(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const ranks = new Array<number>(values.length);
  for (let rank = 0; rank < order.length; rank++) ranks[order[rank]!] = rank;
  return ranks;
}

function spearman(predicted: number[], actual: number[]): number {
  const n = predicted.length;
  if (n < 3) return 0;
  const rp = ranksOf(predicted);
  const ra = ranksOf(actual);
  const mp = rp.reduce((a, b) => a + b, 0) / n;
  const ma = ra.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vp = 0;
  let va = 0;
  for (let i = 0; i < n; i++) {
    cov += (rp[i]! - mp) * (ra[i]! - ma);
    vp += (rp[i]! - mp) ** 2;
    va += (ra[i]! - ma) ** 2;
  }
  if (vp === 0 || va === 0) return 0;
  return cov / Math.sqrt(vp * va);
}

/**
 * Solve a small dense linear system by Gaussian elimination with partial
 * pivoting. Deterministic: the same inputs always take the same pivots.
 */
function solveLinear(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row) => [...row]);
  const b = [...rhs];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    if (pivot !== col) {
      const tmpRow = a[col]!;
      a[col] = a[pivot]!;
      a[pivot] = tmpRow;
      const tmpB = b[col]!;
      b[col] = b[pivot]!;
      b[pivot] = tmpB;
    }
    const diag = a[col]![col]!;
    if (diag === 0) throw new Error('model: singular ridge system');
    for (let r = col + 1; r < n; r++) {
      const factor = a[r]![col]! / diag;
      for (let c = col; c < n; c++) a[r]![c]! -= factor * a[col]![c]!;
      b[r]! -= factor * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r]!;
    for (let c = r + 1; c < n; c++) sum -= a[r]![c]! * x[c]!;
    x[r] = sum / a[r]![r]!;
  }
  return x;
}

// ---------------------------------------------------------------- log-log ridge

/** The design row for one protocol: [1, ln(TVL), ln(chains), momentum]. */
function designRow(p: Protocol): [number, number, number, number] {
  return [1, Math.log(p.tvl_usd), Math.log(Math.max(1, p.chains.length)), momentumFeature(p.change_7d)];
}

interface FittedLogModel {
  betas: [number, number, number, number];
}

/** Closed-form ridge (lambda = 1.0 on the slopes, intercept unpenalised). */
function fitRidge(points: CalPoint[]): [number, number, number, number] {
  const d = 4;
  const xtx: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const xty: number[] = new Array<number>(d).fill(0);
  for (const p of points) {
    const x = designRow(p.protocol);
    const y = Math.log(p.mcap);
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) xtx[i]![j]! += x[i]! * x[j]!;
      xty[i]! += x[i]! * y;
    }
  }
  for (let i = 1; i < d; i++) xtx[i]![i]! += 1.0;
  const solved = solveLinear(xtx, xty);
  return [solved[0]!, solved[1]!, solved[2]!, solved[3]!];
}

/** The log-space base prediction from the global ridge. */
function predictBase(p: Protocol, betas: [number, number, number, number]): number {
  const x = designRow(p);
  return betas[0] + betas[1] * x[1] + betas[2] * x[2] + betas[3] * x[3];
}

function fitLogModel(points: CalPoint[]): FittedLogModel {
  return { betas: fitRidge(points) };
}

/** The conditional launch value: exp of the global ridge prediction. */
function predictLaunchValue(
  p: Protocol,
  model: FittedLogModel,
): { value: number; base: number } {
  const base = predictBase(p, model.betas);
  return { value: Math.exp(base), base };
}

// ---------------------------------------------------------------- comparables

/**
 * Semantic DeFi clusters for the comparables fallback. When a category has
 * fewer than 3 priced peers, peers are drawn from its cluster before any
 * cross-category fill, so a Risk Curator never compares against a bridge.
 * Categories absent here fall straight to the TVL-nearest fill.
 */
const COMPARABLE_CLUSTERS: Record<string, string[]> = {
  'Risk Curators': ['Onchain Capital Allocator', 'Yield', 'Yield Aggregator'],
  'Onchain Capital Allocator': ['Risk Curators', 'Yield', 'Yield Aggregator'],
  Yield: ['Yield Aggregator', 'Risk Curators', 'Onchain Capital Allocator'],
  'Yield Aggregator': ['Yield', 'Risk Curators', 'Onchain Capital Allocator'],
  Lending: ['Uncollateralized Lending', 'CDP', 'CDP Manager'],
  'Uncollateralized Lending': ['Lending', 'CDP', 'CDP Manager'],
  CDP: ['CDP Manager', 'Lending', 'Uncollateralized Lending'],
  'CDP Manager': ['CDP', 'Lending', 'Uncollateralized Lending'],
  'Collateral Management': ['Lending', 'CDP'],
  'Dual-Token Stablecoin': ['CDP', 'Lending'],
  Dexs: ['Perp DEX', 'Derivatives', 'Prediction Market', 'OTC Marketplace'],
  'Perp DEX': ['Dexs', 'Derivatives'],
  Derivatives: ['Dexs', 'Perp DEX', 'Options'],
  Options: ['Derivatives', 'Dexs'],
  'Prediction Market': ['Dexs', 'Derivatives'],
  'OTC Marketplace': ['Dexs'],
  'Liquidity Manager': ['Dexs', 'Yield'],
  'Liquid Staking': ['Liquid Restaking', 'Restaking', 'Staking Pool'],
  'Liquid Restaking': ['Restaking', 'Liquid Staking', 'Restaked BTC'],
  Restaking: ['Liquid Restaking', 'Liquid Staking', 'Restaked BTC'],
  'Restaked BTC': ['Restaking', 'Liquid Restaking'],
  'Staking Pool': ['Liquid Staking', 'Restaking'],
  Bridge: ['Canonical Bridge', 'Cross Chain Bridge'],
  'Canonical Bridge': ['Bridge', 'Cross Chain Bridge'],
  'Cross Chain Bridge': ['Bridge', 'Canonical Bridge'],
  RWA: ['Lending', 'CDP'],
  'Basis Trading': ['Yield', 'Derivatives', 'Farm'],
  Farm: ['Yield', 'Yield Aggregator'],
  'Leveraged Farming': ['Farm', 'Yield', 'Lending'],
  Indexes: ['Yield', 'Yield Aggregator'],
  'Token Locker': ['Lending', 'CDP'],
  Payments: ['Chain', 'Bridge'],
  Privacy: ['Chain'],
  Launchpad: ['Dexs'],
  'NFT Marketplace': ['Dexs'],
  CEX: ['Dexs', 'Perp DEX'],
  'Decentralized AI': ['AI Agents'],
  'AI Agents': ['Decentralized AI'],
  DOR: ['Dexs'],
};

/** 0 = same category, 1 = same semantic cluster, 2 = anywhere else. */
function comparableTier(peerCategory: string, rowCategory: string): number {
  if (peerCategory === rowCategory) return 0;
  const cluster = COMPARABLE_CLUSTERS[rowCategory];
  if (cluster !== undefined && cluster.includes(peerCategory)) return 1;
  return 2;
}

// ---------------------------------------------------------------- token odds

interface OddsModel {
  globalRate: number;
  rates: Map<string, number>;
  rescaleLo: number;
  rescaleHi: number;
}

function fitOdds(snapshot: Snapshot): OddsModel {
  const aged = snapshot.protocols.filter((p) => {
    const age = ageOf(p, snapshot.as_of);
    return age > 180;
  });
  const live = aged.filter(hasLiveToken).length;
  const globalRate = aged.length === 0 ? 0 : live / aged.length;
  const buckets = new Map<string, { n: number; x: number }>();
  for (const p of aged) {
    const key = `${p.category ?? 'unknown'}|${tierOf(p.tvl_usd)}`;
    const entry = buckets.get(key) ?? { n: 0, x: 0 };
    entry.n += 1;
    if (hasLiveToken(p)) entry.x += 1;
    buckets.set(key, entry);
  }
  const rates = new Map<string, number>();
  for (const [key, { n, x }] of buckets) {
    rates.set(key, n >= 5 ? (x + 8 * globalRate) / (n + 8) : globalRate);
  }
  const values = [...rates.values()];
  const rescaleLo = values.length === 0 ? 0 : Math.min(...values);
  const rescaleHi = values.length === 0 ? 0 : Math.max(...values);
  return { globalRate, rates, rescaleLo, rescaleHi };
}

function tokenOdds(p: Protocol, odds: OddsModel, asOf: string): number {
  const key = `${p.category ?? 'unknown'}|${tierOf(p.tvl_usd)}`;
  const base = odds.rates.get(key) ?? odds.globalRate;
  const rescaled = odds.rescaleHi > odds.rescaleLo ? 0.1 + (0.75 * (base - odds.rescaleLo)) / (odds.rescaleHi - odds.rescaleLo) : 0.45;
  return clamp(rescaled * maturityAdj(ageOf(p, asOf)), 0.05, 0.95);
}

// ---------------------------------------------------------------- validation

function runValidation(points: CalPoint[]): ValidationMetadata {
  const sorted = [...points].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const folds = [sorted.filter((_, i) => i % 2 === 0), sorted.filter((_, i) => i % 2 === 1)];
  const predicted: number[] = [];
  const actual: number[] = [];
  const logResiduals: number[] = [];
  for (let f = 0; f < 2; f++) {
    const train = folds[1 - f]!;
    const test = folds[f]!;
    const model = fitLogModel(train);
    for (const p of test) {
      // CV compares the conditional launch value with the protocol's real
      // market cap. The held-out protocols already have tokens, so
      // multiplying by P(token) here would cut every prediction and fake
      // an error floor of about 50%.
      const { value } = predictLaunchValue(p.protocol, model);
      predicted.push(value);
      actual.push(p.mcap);
      logResiduals.push(Math.log(value / p.mcap));
    }
  }
  const errors = predicted.map((pred, i) => Math.abs(pred - actual[i]!) / actual[i]!);
  const mdape = median(errors);
  const within2x = predicted.filter((pred, i) => pred / actual[i]! >= 0.5 && pred / actual[i]! <= 2).length / predicted.length;
  const rho = spearman(predicted, actual);
  const globalMedian = median(points.map((p) => p.multiple));
  return {
    calibrationSampleSize: points.length,
    folds: 2,
    spearmanRho: round4(rho),
    mdapePct: round2(mdape * 100),
    within2xPct: round2(within2x * 100),
    globalMedianMcapTvl: round6(globalMedian),
    cvLogResidualQ25: round4(percentile(logResiduals, 0.25)),
    cvLogResidualQ75: round4(percentile(logResiduals, 0.75)),
  };
}

// ---------------------------------------------------------------- build

export interface ValuationResult {
  rows: ValuationRow[];
  validation: ValidationMetadata;
}

export function buildValuation(snapshot: Snapshot, watchlist: WatchlistResult): ValuationResult {
  const calPoints: CalPoint[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 10_000_000)
    .map((p) => ({
      protocol: p,
      slug: p.slug,
      category: p.category ?? 'unknown',
      tvl: p.tvl_usd,
      mcap: p.mcap_usd!,
      multiple: p.mcap_usd! / p.tvl_usd,
    }));
  const model = fitLogModel(calPoints);
  const odds = fitOdds(snapshot);
  const validation = runValidation(calPoints);
  const watchSet = new Set(snapshot.watchlist);

  // Comparables need a real market cap: a gecko_id alone does not prove
  // one (some listed tokens have no mcap in the snapshot, which would
  // render as a $0 mcap and a 0.00x multiple). Same-category peers first,
  // then the semantic cluster, then the nearest by TVL anywhere.
  const livePeers = snapshot.protocols.filter((p) => hasLiveToken(p) && (p.mcap_usd ?? 0) > 0);
  const tvlOrder = [...snapshot.protocols].sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  const tvlRank = new Map(tvlOrder.map((p, i) => [p.slug, i + 1]));

  const rows: ValuationRow[] = watchlist.board.map((p) => {
    const { value } = predictLaunchValue(p, model);
    const age = ageOf(p, snapshot.as_of);
    const maturity = maturityAdj(age);
    const oddsValue = tokenOdds(p, odds, snapshot.as_of);
    const implied = Math.max(1, Math.round(value * oddsValue));
    const lower = Math.max(1, Math.round(implied * Math.exp(validation.cvLogResidualQ25)));
    const upper = Math.round(implied * Math.exp(validation.cvLogResidualQ75));

    const cat = p.category ?? 'unknown';
    const comparables = [...livePeers]
      .sort((a, b) => {
        const ta = comparableTier(a.category ?? 'unknown', cat);
        const tb = comparableTier(b.category ?? 'unknown', cat);
        if (ta !== tb) return ta - tb;
        return Math.abs(Math.log(a.tvl_usd / p.tvl_usd)) - Math.abs(Math.log(b.tvl_usd / p.tvl_usd));
      })
      .slice(0, 3)
      .map((q) => ({
        name: q.name,
        slug: q.slug,
        category: q.category ?? 'unknown',
        tvl: q.tvl_usd,
        mcap: q.mcap_usd ?? 0,
        mcapTvl: round4((q.mcap_usd ?? 0) / q.tvl_usd),
      }));

    const factors: Factors = {
      betaIntercept: round4(model.betas[0]),
      betaTvl: round4(model.betas[1]),
      betaChains: round4(model.betas[2]),
      betaMomentum: round4(model.betas[3]),
      momentumFeature: round4(momentumFeature(p.change_7d)),
      maturityAdj: maturity,
    };
    const tvlQuality: 'high' | 'medium' | 'low' = p.tvl_usd >= 250_000_000 ? 'high' : p.tvl_usd >= 25_000_000 ? 'medium' : 'low';
    return {
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'unknown',
      chains: p.chains,
      primaryChain: p.chains[0] ?? 'unknown',
      tvl: p.tvl_usd,
      tvlRank: tvlRank.get(p.slug) ?? 0,
      change7d: p.change_7d,
      ageDays: age,
      impliedValue: implied,
      implied_value_usd: implied,
      conditionalLaunchValue: Math.round(value),
      tokenOdds: round4(oddsValue),
      impliedMcapTvl: round4(implied / p.tvl_usd),
      impliedValueLower: lower,
      impliedValueUpper: upper,
      factors,
      tvlQuality,
      comparables,
      onWatchlist: watchSet.has(p.slug),
    };
  });

  rows.sort((a, b) => b.impliedValue - a.impliedValue || b.tvl - a.tvl || (a.slug < b.slug ? -1 : 1));
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });
  return { rows, validation };
}

// ---------------------------------------------------------------- gate check

/**
 * The gate's board checks, run before writing. Returns the first problem,
 * or null when the board is valid.
 */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows, the gate wants 100 to 4000`;
  const slugs = new Set<string>();
  for (const row of rows) {
    if (slugs.has(row.slug)) return `slug ${row.slug} appears twice`;
    slugs.add(row.slug);
  }
  for (const slug of snapshot.watchlist) {
    if (!slugs.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  for (const row of rows) {
    if (!bySlug.has(row.slug)) return `slug ${row.slug} is not one of the snapshot's protocols`;
    if (typeof row.name !== 'string' || row.name.length === 0) return `row ${row.slug} has no name`;
    if (!Number.isInteger(row.rank) || row.rank < 1) return `row ${row.slug} has a bad rank`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 100_000_000_000_000) {
      return `row ${row.slug} has a bad implied_value_usd`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} has ${Array.isArray(row.farm_steps) ? row.farm_steps.length : 0} farm steps, the gate wants 3 to 12`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `row ${row.slug} has a farm step of ${trimmed.length} characters, the gate wants 20 to 600`;
    }
  }
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `ranks are not exactly 1 to ${rows.length}`;
  }
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied_value_usd rises with rank';
  }
  if (new Set(rows.map((r) => r.implied_value_usd)).size === 1 && rows.length > 1) return 'every implied value is the same';
  return null;
}
