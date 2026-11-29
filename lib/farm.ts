// lib/farm.ts — farm plans, economics and verdicts.
//
// Plans are generated from templates by category group, never hand-written
// per protocol. Every step names the protocol, the chain, the minutes, the
// gas cost and the proof (what to screenshot or which transaction hash
// proves completion), so a reader can start in five minutes.
//
// Economics (documented assumptions, same for every row):
// - A retail farmer deploys $1,500 of capital.
// - The airdrop pool, if any, is 5% of the implied launch value.
// - The farmer's share is capital / TVL, amplified 8x for points and
//   activity (points programs reward active addresses far above their
//   capital share), capped at 0.5% of the pool: one retail address cannot
//   take more than that.
// - Gas is priced by chain (Ethereum $6 a step, EVM L2s $0.05, Solana /
//   Sui / Aptos / Near $0.01, everything else $0.25), plus $5.00 of
//   slippage.
// - Hours are the steps' active minutes plus 3 hours of weekly check-ins
//   over the farming window.
// - Opportunity cost is the capital at 5% APR for those hours.
// - Verdict: FARM when net EV is at least $25/hour and token odds are at
//   least 0.40; WATCH when net EV is at least $0 and odds at least 0.15;
//   SKIP otherwise. FARM is meant to be a selective top slice (~25-45 of
//   178 rows), not half the board.

import type { BoardRow, FarmEconomics, FarmStep, ValuationRow } from './model.ts';

const CAPITAL_USD = 1500;
const POOL_PCT = 0.05;
const ACTIVITY_MULTIPLIER = 8;
const MAX_POOL_SHARE = 0.005;
const MONITOR_HOURS = 3;
const OPPORTUNITY_APR = 0.05;
const SLIPPAGE_USD = 5;

/** EVM L2s: a transaction costs about $0.05, not $3. */
const L2_CHAINS = new Set([
  'Base', 'Arbitrum', 'Optimism', 'Polygon', 'zkSync Era', 'Linea', 'Scroll',
  'Blast', 'Mantle', 'Mode', 'Starknet', 'Unichain', 'Ink', 'Soneium', 'Fraxtal',
  'Polygon zkEVM', 'Metis', 'Taiko', 'Zircuit', 'Op_Bnb', 'Lisk', 'Manta',
  'World Chain', 'ApeChain', 'X Layer',
]);

/** Cheap L1s: a transaction costs about $0.01. */
const CHEAP_L1_CHAINS = new Set(['Solana', 'Sui', 'Aptos', 'Near']);

/** Gas per step in whole dollars, by chain. */
function gasUsd(chain: string): number {
  if (chain === 'Ethereum') return 6;
  if (L2_CHAINS.has(chain)) return 0.05;
  if (CHEAP_L1_CHAINS.has(chain)) return 0.01;
  return 0.25;
}

interface StepSpec {
  phase: FarmStep['phase'];
  action: string;
  minutes: number;
  proof: string;
  rationale: string;
}

function fill(template: string, name: string, chain: string): string {
  return template.replaceAll('{name}', name).replaceAll('{chain}', chain);
}

function lendingSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Set up a wallet on ${chain} and fund it with $1,500 USDC plus gas for fees.`, minutes: 10, proof: `Wallet funded; balance visible on the ${chain} explorer.`, rationale: 'A funded wallet is the prerequisite for every later step.' },
    { phase: 'Position', action: `Supply $1,500 USDC to ${name}'s lending market on ${chain} and confirm the deposit on the dashboard.`, minutes: 15, proof: `Position visible on the ${name} dashboard.`, rationale: 'The supply is the position any airdrop is measured on.' },
    { phase: 'Position', action: `Borrow $750 worth of ETH against the USDC supply, keeping the health factor above 1.5.`, minutes: 20, proof: `Borrow transaction hash on the ${chain} explorer.`, rationale: 'Borrowing marks the address as an active user, not a passive depositor.' },
    { phase: 'Activity', action: `Repay half the borrow and re-supply once a week to keep the position active and the health factor above 1.5.`, minutes: 15, proof: `Weekly transaction hashes on the ${chain} explorer.`, rationale: 'Repeat activity separates farmers from one-off deposits.' },
    { phase: 'Retention', action: `Hold the supply position for at least 14 days without withdrawing, so the full window counts toward any snapshot.`, minutes: 5, proof: `Position still open on the ${name} dashboard at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Exit', action: `Repay the borrow in full and withdraw the $1,500 USDC after the snapshot, and save the final transaction hash.`, minutes: 15, proof: `Exit transaction hash on the ${chain} explorer.`, rationale: 'Exiting after the snapshot keeps the whole window eligible.' },
  ];
}

function dexSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Fund a wallet on ${chain} with $1,500 USDC plus gas, and connect it to ${name}.`, minutes: 10, proof: `Wallet funded; balance visible on the ${chain} explorer.`, rationale: 'A funded wallet is the prerequisite for every later step.' },
    { phase: 'Activity', action: `Swap $300 of USDC for ETH on ${name} once a week for four weeks, keeping each trade above $50.`, minutes: 15, proof: `Trade transaction hashes on the ${chain} explorer.`, rationale: 'Weekly trades build a volume history the airdrop can measure.' },
    { phase: 'Position', action: `Provide $1,500 of USDC-ETH liquidity in ${name}'s top pool on ${chain} and confirm the LP position.`, minutes: 20, proof: `LP position visible on the ${name} dashboard.`, rationale: 'Liquidity is the position most DEX airdrops weight highest.' },
    { phase: 'Activity', action: `Trade at least $500 of volume on ${name} each week, using limit orders to keep slippage under 0.5%.`, minutes: 20, proof: `Trade transaction hashes on the ${chain} explorer.`, rationale: 'Volume is the activity metric; limit orders keep the cost down.' },
    { phase: 'Retention', action: `Hold the LP position for at least 7 days without removing liquidity.`, minutes: 5, proof: `LP position still open on the ${name} dashboard at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Exit', action: `Remove liquidity and close open trades after the snapshot, and save the withdrawal transaction hash.`, minutes: 15, proof: `Exit transaction hash on the ${chain} explorer.`, rationale: 'Exiting after the snapshot keeps the whole window eligible.' },
  ];
}

function vaultSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Fund a wallet on ${chain} with $1,500 USDC plus gas, and connect it to ${name}.`, minutes: 10, proof: `Wallet funded; balance visible on the ${chain} explorer.`, rationale: 'A funded wallet is the prerequisite for every later step.' },
    { phase: 'Position', action: `Deposit $1,500 USDC into ${name}'s flagship vault on ${chain} and confirm the vault shares on the dashboard.`, minutes: 15, proof: `Vault shares visible on the ${name} dashboard.`, rationale: 'The vault deposit is the position any airdrop is measured on.' },
    { phase: 'Activity', action: `Open the ${name} points dashboard once a week and confirm the position still accrues points.`, minutes: 10, proof: `Points balance above zero on the ${name} dashboard.`, rationale: 'A points balance is the only public signal a launch is being counted.' },
    { phase: 'Position', action: `Top up the vault with $300 once, so the position shows two separate deposits before any snapshot.`, minutes: 15, proof: `Second deposit transaction hash on the ${chain} explorer.`, rationale: 'Two deposits look like a returning user, not a one-off.' },
    { phase: 'Retention', action: `Hold the vault shares for at least 30 days without withdrawing.`, minutes: 5, proof: `Vault shares still held on the ${name} dashboard at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Exit', action: `Withdraw the vault shares after the snapshot and save the exit transaction hash.`, minutes: 15, proof: `Exit transaction hash on the ${chain} explorer.`, rationale: 'Exiting after the snapshot keeps the whole window eligible.' },
  ];
}

function rwaSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Fund a wallet on ${chain} with $1,500 USDC plus gas; complete ${name}'s KYC if the vault requires it.`, minutes: 20, proof: `KYC approval badge on the ${name} dashboard.`, rationale: 'Some RWA vaults gate deposits behind KYC; check before funding.' },
    { phase: 'Position', action: `Deposit $1,500 USDC into ${name}'s tokenized asset vault on ${chain} and confirm the receipt tokens.`, minutes: 15, proof: `Receipt tokens visible in the wallet on the ${chain} explorer.`, rationale: 'The receipt tokens are the position any airdrop is measured on.' },
    { phase: 'Activity', action: `Claim or compound the vault yield once a week and confirm the balance grows.`, minutes: 10, proof: `Claim transaction hashes on the ${chain} explorer.`, rationale: 'Weekly claims prove the address is active, not dormant.' },
    { phase: 'Retention', action: `Hold the receipt tokens for at least 30 days without selling.`, minutes: 5, proof: `Receipt tokens still held in the wallet at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Exit', action: `Redeem the receipt tokens after the snapshot and save the redemption transaction hash.`, minutes: 15, proof: `Redemption transaction hash on the ${chain} explorer.`, rationale: 'Exiting after the snapshot keeps the whole window eligible.' },
  ];
}

function bridgeSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Fund a wallet on ${chain} with $1,500 USDC plus gas.`, minutes: 10, proof: `Wallet funded; balance visible on the ${chain} explorer.`, rationale: 'A funded wallet is the prerequisite for every later step.' },
    { phase: 'Activity', action: `Bridge $500 USDC from ${chain} to the destination chain through ${name} and confirm arrival.`, minutes: 15, proof: `Bridge transaction hashes on both chains' explorers.`, rationale: 'The outbound bridge is the first countable action.' },
    { phase: 'Activity', action: `Use the bridged USDC once in a dApp on the destination chain, a swap or a deposit.`, minutes: 15, proof: `Destination transaction hash on that chain's explorer.`, rationale: 'Using the funds on the far side proves the bridge was real usage.' },
    { phase: 'Retention', action: `Leave the remaining balance on the destination chain for at least 7 days.`, minutes: 5, proof: `Balance still on the destination chain at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Activity', action: `Bridge $500 USDC back to ${chain} through ${name} after 7 days.`, minutes: 15, proof: `Return bridge transaction hash on the ${chain} explorer.`, rationale: 'A round trip counts as two bridge actions, not one.' },
    { phase: 'Exit', action: `Consolidate the balance back on ${chain} and save both bridge transaction hashes.`, minutes: 10, proof: `Both bridge transaction hashes saved.`, rationale: 'The hashes are the proof if eligibility is ever disputed.' },
  ];
}

function defaultSteps(name: string, chain: string): StepSpec[] {
  return [
    { phase: 'Setup', action: `Fund a wallet on ${chain} with $1,500 USDC plus gas, and connect it to ${name}.`, minutes: 10, proof: `Wallet funded; balance visible on the ${chain} explorer.`, rationale: 'A funded wallet is the prerequisite for every later step.' },
    { phase: 'Position', action: `Deposit $1,500 USDC into ${name} on ${chain} and confirm the position on the dashboard.`, minutes: 15, proof: `Position visible on the ${name} dashboard.`, rationale: 'The deposit is the position any airdrop is measured on.' },
    { phase: 'Activity', action: `Use ${name} once a week for four weeks, a deposit, a swap or a vote, so the address shows repeat activity.`, minutes: 15, proof: `Weekly transaction hashes on the ${chain} explorer.`, rationale: 'Repeat activity separates farmers from one-off deposits.' },
    { phase: 'Retention', action: `Hold the position for at least 14 days without withdrawing.`, minutes: 5, proof: `Position still open on the ${name} dashboard at snapshot time.`, rationale: 'Snapshots reward duration, not just size.' },
    { phase: 'Exit', action: `Withdraw the full position after the snapshot and save the exit transaction hash.`, minutes: 15, proof: `Exit transaction hash on the ${chain} explorer.`, rationale: 'Exiting after the snapshot keeps the whole window eligible.' },
  ];
}

const LENDING_CATEGORIES = new Set(['Lending', 'Uncollateralized Lending', 'CDP', 'CDP Manager']);
const DEX_CATEGORIES = new Set(['Dexs', 'Perp DEX', 'Derivatives', 'Prediction Market', 'OTC Marketplace']);
const VAULT_CATEGORIES = new Set([
  'Risk Curators',
  'Onchain Capital Allocator',
  'Yield',
  'Yield Aggregator',
  'Restaking',
  'Liquid Restaking',
  'Restaked BTC',
  'Basis Trading',
  'Farm',
]);
const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);

function templateFor(category: string): (name: string, chain: string) => StepSpec[] {
  if (LENDING_CATEGORIES.has(category)) return lendingSteps;
  if (DEX_CATEGORIES.has(category)) return dexSteps;
  if (VAULT_CATEGORIES.has(category)) return vaultSteps;
  if (category === 'RWA') return rwaSteps;
  if (BRIDGE_CATEGORIES.has(category)) return bridgeSteps;
  return defaultSteps;
}

function risksFor(row: ValuationRow): string[] {
  const risks: string[] = [];
  if (row.tokenOdds < 0.2) risks.push('No points program has been announced; a launch is speculative at these odds.');
  if (row.chains.length === 1) risks.push(`TVL is concentrated on ${row.chains[0]} — a single-chain shock hits the whole position.`);
  if (row.ageDays > 1095) risks.push(`Running ${row.ageDays} days with no token: the team may never launch one.`);
  if (row.change7d !== null && row.change7d < -10) risks.push(`TVL is down ${row.change7d}% over 7 days; momentum is against the protocol.`);
  if (row.category === 'Risk Curators' || row.category === 'Onchain Capital Allocator') {
    risks.push('Vault TVL is managed capital; a token, if any, may accrue to the manager rather than to depositors.');
  }
  if (row.impliedValue < 1_000_000) risks.push('Implied value is small; even a launch may pay little after dilution.');
  risks.push('Airdrop terms, if any, are unannounced: allocation, vesting and eligibility are unknown.');
  return risks.slice(0, 5);
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Attach the farm plan, economics and verdict to every valuation row. */
export function attachFarmPlans(rows: ValuationRow[]): BoardRow[] {
  return rows.map((row) => {
    const template = templateFor(row.category);
    const chain = row.primaryChain;
    const specs = template(row.name, chain);
    const gas = gasUsd(chain);
    const steps: FarmStep[] = specs.map((spec, i) => ({
      step: i + 1,
      phase: spec.phase,
      action: fill(spec.action, row.name, chain),
      chain,
      estMinutes: spec.minutes,
      estCostUsd: gas,
      proof: fill(spec.proof, row.name, chain),
      rationale: spec.rationale,
    }));
    const minutes = steps.reduce((n, s) => n + s.estMinutes, 0);
    const hours = round2(minutes / 60 + MONITOR_HOURS);
    const gasAndSlippage = round2(steps.reduce((n, s) => n + s.estCostUsd, 0) + SLIPPAGE_USD);
    const pool = POOL_PCT * row.impliedValue;
    const share = CAPITAL_USD / row.tvl;
    const expectedAirdrop = round2(Math.min(pool * share * ACTIVITY_MULTIPLIER, pool * MAX_POOL_SHARE));
    const opportunity = round2((CAPITAL_USD * OPPORTUNITY_APR * hours) / 8760);
    const netEv = round2(expectedAirdrop - gasAndSlippage - opportunity);
    const netEvPerHour = round2(netEv / hours);
    const economics: FarmEconomics = {
      estAirdropPoolPct: POOL_PCT,
      estCapitalRequiredUsd: CAPITAL_USD,
      estGasAndSlippageUsd: gasAndSlippage,
      estHoursTotal: hours,
      estNetEvPerHourUsd: netEvPerHour,
      expectedAirdropUsd: expectedAirdrop,
    };
    const verdict: 'FARM' | 'WATCH' | 'SKIP' =
      netEvPerHour >= 25 && row.tokenOdds >= 0.4 ? 'FARM' : netEvPerHour >= 0 && row.tokenOdds >= 0.15 ? 'WATCH' : 'SKIP';
    const farmSteps = steps.map(
      (s) => `${s.action} (${s.estMinutes} min, ~$${s.estCostUsd} gas on ${s.chain}). Proof: ${s.proof}`,
    );
    return {
      ...row,
      farmVerdict: verdict,
      farmEconomics: economics,
      farmPlan: { steps, risks: risksFor(row) },
      farm_steps: farmSteps,
    };
  });
}
