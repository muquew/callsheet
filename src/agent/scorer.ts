import type { Call, Enrichment, PoolSnapshot, ScoreTerm } from "../shared/types.js";

// Funnel gates + scoring model. Every term derives from a real API figure;
// unknown inputs score a labelled neutral 0.5. See DESIGN.md.

export const GATES = {
  minAgeMin: 3,
  maxAgeMin: 60, // drop tracked pools that never pass within an hour
  minReserveUsd: 5_000,
  bondingCurveMinFdvUsd: 15_000,
  bondingCurveMinVolumeH1: 3_000,
  minUniqueTradersH1: 25,
  minVolumeH1: 2_000,
  minTxnsH1: 30,
  quoteAllowlist: new Set(["SOL", "USDC", "WSOL"]),
};

export type GateResult = { pass: true } | { pass: false; reason: string };

export function checkGates(pool: PoolSnapshot, ageMin: number): GateResult {
  if (ageMin < GATES.minAgeMin) return { pass: false, reason: "survival" };
  if (!GATES.quoteAllowlist.has(pool.quoteSymbol.toUpperCase()))
    return { pass: false, reason: "quote" };
  const liqOk =
    (pool.reserveUsd !== null && pool.reserveUsd >= GATES.minReserveUsd) ||
    (pool.reserveUsd === null &&
      (pool.fdvUsd ?? 0) >= GATES.bondingCurveMinFdvUsd &&
      pool.volumeUsd.h1 >= GATES.bondingCurveMinVolumeH1);
  if (!liqOk) return { pass: false, reason: "liquidity" };
  if (pool.txns.h1.uniqueTraders < GATES.minUniqueTradersH1)
    return { pass: false, reason: "breadth" };
  if (pool.volumeUsd.h1 < GATES.minVolumeH1 || pool.txns.h1.buys + pool.txns.h1.sells < GATES.minTxnsH1)
    return { pass: false, reason: "activity" };
  return { pass: true };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const logScale = (x: number, lo: number, hi: number) =>
  clamp01((Math.log10(Math.max(x, 1)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
const fmtUsd = (x: number | null) =>
  x === null ? "unknown" : "$" + Math.round(x).toLocaleString("en-US");

export interface ScoreResult {
  score: number;
  call: Call;
  terms: ScoreTerm[];
  reasons: string[];
  overrides: string[];
}

export function scorePool(
  pool: PoolSnapshot,
  enrichment: Enrichment,
  ageMin: number,
  firstSeenPriceUsd: number | null,
): ScoreResult {
  const terms: ScoreTerm[] = [];
  const reasons: string[] = [];
  const overrides: string[] = [];
  const add = (t: Omit<ScoreTerm, "points">) =>
    terms.push({ ...t, points: Math.round(t.weight * t.value * 10) / 10 });

  // Liquidity depth (20)
  if (pool.reserveUsd !== null) {
    add({
      key: "liquidity", label: "Liquidity depth", weight: 20,
      value: logScale(pool.reserveUsd, 5_000, 250_000),
      input: `reserve ${fmtUsd(pool.reserveUsd)}`,
      formula: "log scale $5k→0, $250k→1",
    });
    if (pool.reserveUsd >= 50_000) reasons.push(`deep reserve (${fmtUsd(pool.reserveUsd)})`);
    if (pool.reserveUsd < 10_000) reasons.push(`thin reserve (${fmtUsd(pool.reserveUsd)})`);
  } else if (pool.fdvUsd !== null) {
    add({
      key: "liquidity", label: "Liquidity depth", weight: 20,
      value: logScale(pool.fdvUsd / 10, 5_000, 250_000),
      input: `reserve unknown (bonding curve), fdv ${fmtUsd(pool.fdvUsd)}`,
      formula: "fdv/10 proxy, log scale $5k→0, $250k→1",
    });
    reasons.push("still on bonding curve (reserve not reported)");
  } else {
    add({
      key: "liquidity", label: "Liquidity depth", weight: 20, value: 0.5, unknown: true,
      input: "reserve and fdv unknown", formula: "neutral 0.5 when unknown",
    });
  }

  // Authority safety (20 = mint 10 + freeze 10)
  const authPart = (revoked: boolean | null, label: string) =>
    revoked === null
      ? { value: 0.5, input: `${label} authority unknown`, unknown: true }
      : { value: revoked ? 1 : 0, input: `${label} authority ${revoked ? "revoked" : "LIVE"}`, unknown: false };
  const mint = authPart(enrichment.mintAuthorityRevoked, "mint");
  const freeze = authPart(enrichment.freezeAuthorityRevoked, "freeze");
  add({
    key: "authority", label: "Authority safety", weight: 20,
    value: (mint.value + freeze.value) / 2,
    input: `${mint.input}; ${freeze.input}`,
    formula: "mint revoked = half, freeze revoked = half",
    unknown: mint.unknown && freeze.unknown,
  });
  if (enrichment.mintAuthorityRevoked === false) reasons.push("mint authority still live (supply can inflate)");
  if (enrichment.freezeAuthorityRevoked === false) reasons.push("freeze authority still live (wallets can be frozen)");
  if (enrichment.mintAuthorityRevoked && enrichment.freezeAuthorityRevoked)
    reasons.push("mint + freeze authorities revoked");

  // Holder concentration (15)
  if (enrichment.top10SharePct !== null) {
    add({
      key: "holders", label: "Holder concentration", weight: 15,
      value: clamp01((60 - enrichment.top10SharePct) / 40),
      input: `top-10 hold ${enrichment.top10SharePct.toFixed(1)}% of supply`,
      formula: "≤20%→1, ≥60%→0, linear",
    });
    if (enrichment.top10SharePct > 40) reasons.push(`top-10 concentration ${enrichment.top10SharePct.toFixed(0)}%`);
    if (enrichment.top10SharePct <= 20) reasons.push("holder base looks distributed");
  } else {
    add({
      key: "holders", label: "Holder concentration", weight: 15, value: 0.5, unknown: true,
      input: "holder data unavailable", formula: "neutral 0.5 when unknown",
    });
  }

  // Trader breadth (15)
  const { buyers, sellers, uniqueTraders } = pool.txns.h1;
  const balance = buyers + sellers > 0 ? 1 - Math.abs(buyers - sellers) / (buyers + sellers) : 0;
  add({
    key: "breadth", label: "Trader breadth", weight: 15,
    value: clamp01(logScale(uniqueTraders, 25, 500) * (0.6 + 0.4 * balance)),
    input: `${uniqueTraders} unique traders (1h), ${buyers} buyers / ${sellers} sellers`,
    formula: "log scale 25→0, 500→1, scaled by buyer/seller balance",
  });
  if (uniqueTraders >= 150) reasons.push(`broad trader base (${uniqueTraders} in 1h)`);

  // Volume quality (10): turnover sanity
  if (pool.reserveUsd !== null && pool.reserveUsd > 0) {
    const turnover = pool.volumeUsd.h1 / pool.reserveUsd;
    const v = turnover < 0.05 ? turnover / 0.05 : turnover <= 1.5 ? 1 : clamp01(1.5 / turnover);
    add({
      key: "volume", label: "Volume quality", weight: 10, value: v,
      input: `1h volume ${fmtUsd(pool.volumeUsd.h1)}, turnover ${turnover.toFixed(2)}× reserve`,
      formula: "turnover 0.05–1.5× healthy; extremes penalized (dead or wash-like)",
    });
    if (turnover > 3) reasons.push("turnover looks wash-like");
  } else {
    add({
      key: "volume", label: "Volume quality", weight: 10, value: 0.5, unknown: true,
      input: `1h volume ${fmtUsd(pool.volumeUsd.h1)}, reserve unknown`,
      formula: "neutral 0.5 when turnover cannot be computed",
    });
  }

  // GT trust (10)
  if (enrichment.gtScore !== null) {
    add({
      key: "gt", label: "GeckoTerminal trust", weight: 10,
      value: clamp01(enrichment.gtScore / 100),
      input: `gt_score ${enrichment.gtScore}/100${enrichment.isHoneypot ? ", HONEYPOT flagged" : ""}`,
      formula: "gt_score / 100",
    });
  } else {
    add({
      key: "gt", label: "GeckoTerminal trust", weight: 10, value: 0.5, unknown: true,
      input: "gt_score unavailable (needs Analyst key token-info)",
      formula: "neutral 0.5 when unknown",
    });
  }

  // Survival & momentum (10)
  const ageValue = clamp01((ageMin - GATES.minAgeMin) / (60 - GATES.minAgeMin));
  let momentumValue = 0.5;
  let momentumInput = "no first-seen price yet";
  if (firstSeenPriceUsd && pool.priceUsd) {
    const change = pool.priceUsd / firstSeenPriceUsd - 1;
    momentumValue = clamp01(0.5 + change); // -50% -> 0, +50% -> 1
    momentumInput = `price ${(change * 100).toFixed(0)}% vs first seen`;
    if (change <= -0.8) overrides.push("price down ≥80% from first seen");
    if (change <= -0.5) reasons.push("price already halved since first seen");
  }
  add({
    key: "survival", label: "Survival & momentum", weight: 10,
    value: (ageValue + momentumValue) / 2,
    input: `age ${ageMin.toFixed(0)} min; ${momentumInput}`,
    formula: "half age survived (3→60 min), half price vs first seen",
  });

  // Hard-avoid overrides
  if (enrichment.isHoneypot) overrides.push("honeypot flagged by GeckoTerminal");
  if (
    enrichment.mintAuthorityRevoked === false &&
    enrichment.top10SharePct !== null &&
    enrichment.top10SharePct > 40
  )
    overrides.push("mint authority live + top-10 > 40%");
  if (pool.reserveUsd !== null && pool.reserveUsd < 1_000 && ageMin >= 10)
    overrides.push("reserve under $1,000 after 10 min");

  const score = Math.round(terms.reduce((s, t) => s + t.points, 0));
  const call: Call = overrides.length > 0 ? "AVOID" : score >= 65 ? "WATCH" : score >= 45 ? "INVESTIGATE" : "AVOID";
  if (reasons.length === 0) reasons.push("no standout signals either way");
  return { score, call, terms, reasons, overrides };
}
