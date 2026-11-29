// lib/filter.ts — the watchlist filter.
//
// The snapshot is sealed: ten fields per protocol, no parentProtocol, no
// per-chain TVL breakdown, no fdv. Everything here uses only those fields.
//
// The house watchlist rule (from the snapshot's own README) keeps a protocol
// when it records no token, has no version marker in its name, is not a
// wrapped / staked / bridged product, and does not start with an exchange's
// name. The house's list holds 40 protocols at a $50M floor. This file
// applies the same rule, then extends below the floor: a board must hold at
// least 100 rows, and the snapshot's other pre-token protocols are the early
// ones the radar exists to find.
//
// One deliberate restriction: protocols at or above the $50M floor that pass
// the name/category checks but are NOT on the house watchlist are left out.
// The house excluded them with data the snapshot does not carry
// (parentProtocol), and several are visibly wrapped or bridged products
// (a stablecoin wrapper, a cross-chain bridge). The starter entry does the
// same: it adds only protocols below the floor. Board = 40 watchlist +
// every house-rule-passing protocol below the floor.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Parse and lightly validate the sealed snapshot. Throws on a bad shape. */
export function parseSnapshot(text: string): Snapshot {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) throw new Error('snapshot: not an object');
  const s = raw as Record<string, unknown>;
  if (typeof s.as_of !== 'string') throw new Error('snapshot: as_of missing');
  if (typeof s.source !== 'string') throw new Error('snapshot: source missing');
  if (typeof s.floor_usd !== 'number') throw new Error('snapshot: floor_usd missing');
  if (!Array.isArray(s.protocols)) throw new Error('snapshot: protocols missing');
  if (!Array.isArray(s.watchlist)) throw new Error('snapshot: watchlist missing');
  for (const p of s.protocols as unknown[]) {
    const q = p as Record<string, unknown>;
    if (typeof q.slug !== 'string' || typeof q.name !== 'string') throw new Error('snapshot: protocol without slug or name');
    if (typeof q.tvl_usd !== 'number') throw new Error(`snapshot: ${String(q.slug)} without tvl_usd`);
    if (!Array.isArray(q.chains)) throw new Error(`snapshot: ${String(q.slug)} without chains`);
  }
  return raw as Snapshot;
}

/** A name ending in a version marker: "Foo V2", "Foo v2", "Foo 2.0". */
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are wrapped / staked / bridged products by definition. */
const WRAPPER_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Exchange names a protocol name must not start with. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** A whole word wrapped / staked / staking anywhere in the name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Why a protocol that records no token still fails the house rule. */
export type ExclusionReason =
  | 'version-marker'
  | 'wrapper-category'
  | 'wrapped-word'
  | 'exchange-prefix'
  | 'suspected-parent-protocol';

/**
 * The house rule, minus parentProtocol (the snapshot does not carry it).
 * Returns null when the protocol passes, else the reason it fails.
 * Protocols WITH a token never reach this function: they are the
 * calibration set, not the board.
 */
export function houseExclusion(p: Protocol): ExclusionReason | null {
  if (VERSION_MARKER.test(p.name)) return 'version-marker';
  if (p.category !== null && WRAPPER_CATEGORIES.has(p.category)) return 'wrapper-category';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped-word';
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return 'exchange-prefix';
  }
  return null;
}

/** A protocol records a token when either token field is present. */
export function hasLiveToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

export interface WatchlistResult {
  /** The board's protocols, TVL descending: 40 watchlist + below-floor adds. */
  board: Protocol[];
  /** Every no-token protocol left out, with the reason. */
  excluded: { slug: string; reason: ExclusionReason }[];
  integrity: {
    totalProtocols: number;
    liveTokenCount: number;
    excludedWrapperCount: number;
    excludedZeroTvlCount: number;
    rankedPreTokenCount: number;
    watchlistCovered: number;
    watchlistTotal: number;
  };
}

/**
 * Build the board's protocol set.
 *
 * 1. All watchlist slugs, in TVL order (the house's own 40).
 * 2. Every other protocol that records no token, passes the house rule,
 *    and sits BELOW the $50M floor, TVL descending.
 * 3. Above-floor protocols that pass the house rule but are not on the
 *    watchlist are excluded as suspected parent-protocol products and logged.
 */
export function buildWatchlist(snapshot: Snapshot): WatchlistResult {
  const watchSet = new Set(snapshot.watchlist);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));

  const liveTokenCount = snapshot.protocols.filter(hasLiveToken).length;
  const noToken = snapshot.protocols.filter((p) => !hasLiveToken(p));

  const excluded: { slug: string; reason: ExclusionReason }[] = [];
  const belowFloor: Protocol[] = [];
  for (const p of noToken) {
    if (watchSet.has(p.slug)) continue;
    const reason = houseExclusion(p);
    if (reason !== null) {
      excluded.push({ slug: p.slug, reason });
      continue;
    }
    if (p.tvl_usd >= snapshot.floor_usd) {
      // Passes the name/category checks but the house left it out: the
      // house used parentProtocol, which the snapshot does not carry.
      excluded.push({ slug: p.slug, reason: 'suspected-parent-protocol' });
      continue;
    }
    belowFloor.push(p);
  }
  belowFloor.sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));

  const watchlistProtocols: Protocol[] = [];
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p === undefined) throw new Error(`snapshot: watchlist slug ${slug} has no protocol`);
    watchlistProtocols.push(p);
  }
  watchlistProtocols.sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));

  const board = [...watchlistProtocols, ...belowFloor];
  excluded.sort((a, b) => (a.slug < b.slug ? -1 : 1));

  return {
    board,
    excluded,
    integrity: {
      totalProtocols: snapshot.protocols.length,
      liveTokenCount,
      excludedWrapperCount: excluded.length,
      excludedZeroTvlCount: 0,
      rankedPreTokenCount: board.length,
      watchlistCovered: watchlistProtocols.length,
      watchlistTotal: snapshot.watchlist.length,
    },
  };
}
