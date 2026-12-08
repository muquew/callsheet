import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Decision, Recheck, Snapshot } from "../shared/types.js";

// DEV ONLY: writes a clearly-labelled MOCK snapshot so the dashboard can be
// built and screenshotted before the agent has real calls. Symbols are
// MOCK-* on purpose. This never touches decisions.jsonl, and the dashboard
// shows a loud MOCK banner whenever snapshot.mock is true.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
const fakeHash = (seed: string) => seed.repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, "a");

function mockCall(
  seq: number, symbol: string, call: Decision["call"], score: number, minsAgo: number,
  price: number, reserve: number, rechecks: Recheck[],
): Decision & { rechecks: Recheck[] } {
  const term = (key: string, label: string, weight: number, value: number, input: string, formula: string) => ({
    key, label, weight, value, points: Math.round(weight * value * 10) / 10, input, formula,
  });
  return {
    seq, ts: iso(minsAgo), pool: `MOCKPOOL${seq}`, token: `MOCKTOKEN${seq}`,
    symbol, name: `${symbol} (mock)`, dex: "pump-fun", call, score,
    terms: [
      term("liquidity", "Liquidity depth", 20, 0.7, `reserve $${reserve.toLocaleString()}`, "log scale $5k→0, $250k→1"),
      term("authority", "Authority safety", 20, 1, "mint authority revoked; freeze authority revoked", "mint revoked = half, freeze revoked = half"),
      term("holders", "Holder concentration", 15, 0.6, "top-10 hold 36.0% of supply", "≤20%→1, ≥60%→0, linear"),
      term("breadth", "Trader breadth", 15, 0.55, "120 unique traders (1h), 80 buyers / 55 sellers", "log scale 25→0, 500→1, scaled by balance"),
      term("volume", "Volume quality", 10, 0.9, "1h volume $18,000, turnover 0.43× reserve", "turnover 0.05–1.5× healthy"),
      term("gt", "GeckoTerminal trust", 10, 0.5, "gt_score unavailable (needs Analyst key token-info)", "neutral 0.5 when unknown"),
      term("survival", "Survival & momentum", 10, 0.65, "age 24 min; price +18% vs first seen", "half age, half price vs first seen"),
    ],
    inputs: {
      priceUsd: price, reserveUsd: reserve, fdvUsd: reserve * 4, volumeH1: 18_000,
      uniqueTradersH1: 120, poolAgeMin: 24,
      enrichment: {
        mintAuthorityRevoked: true, freezeAuthorityRevoked: true, top10SharePct: 36,
        holderCount: null, gtScore: null, isHoneypot: null,
        notes: ["top-10 includes pool/bonding-curve vaults (upper bound)"],
      },
    },
    reasons: ["mock reason — dev preview only"], overrides: [],
    prevHash: fakeHash(String(seq)), hash: fakeHash(String(seq + 1)),
    rechecks,
  };
}

const snapshot: Snapshot = {
  generatedAt: new Date(now).toISOString(),
  mock: true,
  dataSource: "geckoterminal-keyless",
  funnel: {
    seen: 12_480, tracked: 86, called: 3,
    gatedOut: { survival: 9_102, quote: 210, liquidity: 2_640, breadth: 388, activity: 54 },
  },
  calls: [
    mockCall(3, "MOCK-WATCH", "WATCH", 72, 95, 0.00042, 42_000, [
      { seq: 3, ts: iso(35), horizonH: 1, priceUsd: 0.00051, reserveUsd: 48_000, alive: true, priceChangePctFromCall: 21.4 },
    ]),
    mockCall(2, "MOCK-AVOID", "AVOID", 28, 300, 0.00011, 6_200, [
      { seq: 2, ts: iso(240), horizonH: 1, priceUsd: 0.00003, reserveUsd: 900, alive: true, priceChangePctFromCall: -72.7 },
    ]),
    mockCall(1, "MOCK-INVESTIGATE", "INVESTIGATE", 54, 1_500, 0.0009, 21_000, [
      { seq: 1, ts: iso(1_440), horizonH: 1, priceUsd: 0.0011, reserveUsd: 25_000, alive: true, priceChangePctFromCall: 22.2 },
      { seq: 1, ts: iso(60), horizonH: 24, priceUsd: 0.0002, reserveUsd: 300, alive: false, priceChangePctFromCall: -77.8 },
    ]),
  ],
  board: [
    {
      pool: "MOCKPOOL3", token: "MOCKTOKEN3", symbol: "MOCK-WATCH", name: "MOCK-WATCH (mock)",
      dex: "pump-fun", ageMin: 95, score: 72, call: "WATCH", reserveUsd: 48_000,
      fdvUsd: 168_000, volumeH1: 18_000, uniqueTradersH1: 120, priceUsd: 0.00051,
      priceHistory: [0.0004, 0.00042, 0.00039, 0.00046, 0.00051].map((p, i) => ({ ts: iso(95 - i * 20), priceUsd: p })),
      imageUrl: null,
    },
    {
      pool: "MOCKPOOL9", token: "MOCKTOKEN9", symbol: "MOCK-TRACKING", name: "MOCK-TRACKING (mock)",
      dex: "raydium", ageMin: 6, score: null, call: null, reserveUsd: 9_400,
      fdvUsd: 31_000, volumeH1: 3_100, uniqueTradersH1: 41, priceUsd: 0.00007,
      priceHistory: [0.00006, 0.00007].map((p, i) => ({ ts: iso(6 - i * 3), priceUsd: p })),
      imageUrl: null,
    },
  ],
  grading: {
    watch: { calls: 1, graded24h: 0, alive24hPct: null, medianChange1hPct: 21.4, medianChange6hPct: null, medianChange24hPct: null, deadOrDown50Pct: null, moonedPct: null },
    avoid: { calls: 1, graded24h: 0, alive24hPct: null, medianChange1hPct: -72.7, medianChange6hPct: null, medianChange24hPct: null, deadOrDown50Pct: null, moonedPct: null },
    investigate: { calls: 1, graded24h: 1, alive24hPct: 0, medianChange1hPct: 22.2, medianChange6hPct: null, medianChange24hPct: -77.8, deadOrDown50Pct: 100, moonedPct: 0 },
  },
  agent: { startedAt: iso(1_560), polls: 1_560, lastPollAt: iso(0), version: "0.1.0" },
};

mkdirSync(join(ROOT, "data"), { recursive: true });
writeFileSync(join(ROOT, "data", "snapshot.json"), JSON.stringify(snapshot, null, 1));
console.log("MOCK snapshot written to data/snapshot.json (dev only, mock: true)");
