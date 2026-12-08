import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, configFromEnv } from "./coingecko.js";
import { SolanaRpc } from "./solana-rpc.js";
import { checkGates, scorePool, GATES } from "./scorer.js";
import { DecisionLog, appendRecheck, readDecisions, readRechecks } from "./log.js";
import type {
  BoardEntry, Decision, Enrichment, GradeBucket, PoolSnapshot, Recheck, Snapshot,
} from "../shared/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = join(ROOT, "data");
const DECISIONS = join(DATA, "decisions.jsonl");
const RECHECKS = join(DATA, "rechecks.jsonl");
const STATE = join(DATA, "state.json");
const SNAPSHOT = join(DATA, "snapshot.json");
const VERSION = "0.1.0";

interface Tracked {
  pool: PoolSnapshot;
  firstSeenAt: string;
  firstSeenPriceUsd: number | null;
  priceHistory: { ts: string; priceUsd: number }[];
  calledSeq: number | null;
  lastGateReason: string | null;
  lastSeenAt: string;
}

interface AgentState {
  startedAt: string;
  polls: number;
  lastPollAt: string | null;
  seenPools: string[];
  gatedOut: Record<string, number>;
  tracked: Record<string, Tracked>;
}

function loadState(): AgentState {
  if (existsSync(STATE)) {
    try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { /* fall through */ }
  }
  return {
    startedAt: new Date().toISOString(), polls: 0, lastPollAt: null,
    seenPools: [], gatedOut: {}, tracked: {},
  };
}

const ageMin = (pool: PoolSnapshot, now = Date.now()) =>
  (now - Date.parse(pool.poolCreatedAt)) / 60_000;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const pct = (n: number, d: number): number | null => (d === 0 ? null : Math.round((n / d) * 1000) / 10);

function grade(decisions: Decision[], rechecks: Recheck[], call: Decision["call"]): GradeBucket {
  const mine = decisions.filter((d) => d.call === call);
  const bySeq = new Map<number, Recheck[]>();
  for (const r of rechecks) bySeq.set(r.seq, [...(bySeq.get(r.seq) ?? []), r]);
  const at = (h: number) =>
    mine.flatMap((d) => (bySeq.get(d.seq) ?? []).filter((r) => r.horizonH === h));
  const changes = (h: number) =>
    at(h).map((r) => r.priceChangePctFromCall).filter((x): x is number => x !== null);
  const r24 = at(24);
  return {
    calls: mine.length,
    graded24h: r24.length,
    alive24hPct: pct(r24.filter((r) => r.alive).length, r24.length),
    medianChange1hPct: median(changes(1)),
    medianChange6hPct: median(changes(6)),
    medianChange24hPct: median(changes(24)),
    deadOrDown50Pct: pct(
      r24.filter((r) => !r.alive || (r.priceChangePctFromCall ?? 0) <= -50).length, r24.length),
    moonedPct: pct(r24.filter((r) => (r.priceChangePctFromCall ?? 0) >= 200).length, r24.length),
  };
}

async function enrich(
  pool: PoolSnapshot, cg: CoinGeckoClient, rpc: SolanaRpc,
): Promise<Enrichment> {
  const [auth, top10, info] = await Promise.all([
    rpc.authorities(pool.token),
    rpc.top10SharePct(pool.token),
    cg.tokenInfo(pool.token),
  ]);
  const notes: string[] = [];
  if (top10.note) notes.push(top10.note);
  if (!cg.hasKey) notes.push("gt_score unavailable without Analyst key");
  return {
    mintAuthorityRevoked: auth.mintAuthorityRevoked,
    freezeAuthorityRevoked: auth.freezeAuthorityRevoked,
    top10SharePct: top10.pct,
    holderCount: info?.holderCount ?? null,
    gtScore: info?.gtScore ?? null,
    isHoneypot: info?.isHoneypot ?? null,
    notes,
  };
}

async function cycle(
  cg: CoinGeckoClient, rpc: SolanaRpc, log: DecisionLog, state: AgentState,
): Promise<void> {
  const now = new Date();
  state.polls++;
  state.lastPollAt = now.toISOString();
  const seen = new Set(state.seenPools);

  // 1. Discover new pools.
  const fresh = await cg.newPools(3);
  const inFeed = new Set<string>();
  for (const pool of fresh) {
    inFeed.add(pool.pool);
    if (!seen.has(pool.pool)) { seen.add(pool.pool); }
    const t = state.tracked[pool.pool];
    if (t) {
      t.pool = pool;
      t.lastSeenAt = now.toISOString();
      if (pool.priceUsd !== null) {
        t.priceHistory.push({ ts: now.toISOString(), priceUsd: pool.priceUsd });
        if (t.priceHistory.length > 240) t.priceHistory.shift();
      }
    } else if (ageMin(pool) <= GATES.maxAgeMin) {
      state.tracked[pool.pool] = {
        pool, firstSeenAt: now.toISOString(), firstSeenPriceUsd: pool.priceUsd,
        priceHistory: pool.priceUsd !== null ? [{ ts: now.toISOString(), priceUsd: pool.priceUsd }] : [],
        calledSeq: null, lastGateReason: null, lastSeenAt: now.toISOString(),
      };
    }
  }
  state.seenPools = [...seen].slice(-50_000);

  // 2. Refresh tracked pools that fell out of the feed but are near/past gate age
  //    (bounded per cycle; keyless mode refreshes far fewer).
  const refreshBudget = cg.hasKey ? 25 : 2;
  let refreshed = 0;
  for (const t of Object.values(state.tracked)) {
    if (refreshed >= refreshBudget) break;
    if (inFeed.has(t.pool.pool) || t.calledSeq !== null) continue;
    if (ageMin(t.pool) < GATES.minAgeMin - 1) continue;
    const updated = await cg.poolByAddress(t.pool.pool);
    refreshed++;
    if (updated) {
      t.pool = updated;
      t.lastSeenAt = now.toISOString();
      if (updated.priceUsd !== null)
        t.priceHistory.push({ ts: now.toISOString(), priceUsd: updated.priceUsd });
    }
  }

  // 3. Funnel + calls.
  for (const [addr, t] of Object.entries(state.tracked)) {
    const age = ageMin(t.pool);
    if (t.calledSeq === null) {
      const gate = checkGates(t.pool, age);
      if (gate.pass) {
        const enrichment = await enrich(t.pool, cg, rpc);
        const result = scorePool(t.pool, enrichment, age, t.firstSeenPriceUsd);
        const decision = log.append({
          ts: new Date().toISOString(),
          pool: t.pool.pool, token: t.pool.token, symbol: t.pool.symbol,
          name: t.pool.name, dex: t.pool.dex,
          call: result.call, score: result.score, terms: result.terms,
          inputs: {
            priceUsd: t.pool.priceUsd, reserveUsd: t.pool.reserveUsd,
            fdvUsd: t.pool.fdvUsd, volumeH1: t.pool.volumeUsd.h1,
            uniqueTradersH1: t.pool.txns.h1.uniqueTraders,
            poolAgeMin: Math.round(age * 10) / 10, enrichment,
          },
          reasons: result.reasons, overrides: result.overrides,
        });
        t.calledSeq = decision.seq;
        console.log(`[call #${decision.seq}] ${decision.call} ${decision.symbol} score=${decision.score}`);
      } else {
        t.lastGateReason = gate.reason;
        if (age > GATES.maxAgeMin) {
          state.gatedOut[gate.reason] = (state.gatedOut[gate.reason] ?? 0) + 1;
          delete state.tracked[addr];
        }
      }
    } else if (age > 60 * 30) {
      delete state.tracked[addr]; // called pools leave the board after 30h; log keeps them
    }
  }

  // 4. Rechecks (+1h/+6h/+24h) for past calls.
  const decisions = readDecisions(DECISIONS);
  const rechecks = readRechecks(RECHECKS);
  const done = new Set(rechecks.map((r) => `${r.seq}:${r.horizonH}`));
  for (const d of decisions) {
    for (const horizonH of [1, 6, 24]) {
      if (done.has(`${d.seq}:${horizonH}`)) continue;
      if (Date.now() - Date.parse(d.ts) < horizonH * 3_600_000) continue;
      const pool = await cg.poolByAddress(d.pool);
      const price = pool?.priceUsd ?? null;
      const change =
        price !== null && d.inputs.priceUsd
          ? Math.round((price / d.inputs.priceUsd - 1) * 1000) / 10
          : null;
      const alive =
        pool !== null &&
        (pool.reserveUsd === null || pool.reserveUsd >= 500) &&
        (change === null || change > -90);
      appendRecheck(RECHECKS, {
        seq: d.seq, ts: new Date().toISOString(), horizonH,
        priceUsd: price, reserveUsd: pool?.reserveUsd ?? null, alive,
        priceChangePctFromCall: change,
      });
      console.log(`[recheck #${d.seq} +${horizonH}h] ${d.symbol} alive=${alive} change=${change}%`);
    }
  }

  // 5. Snapshot for the dashboard.
  const allRechecks = readRechecks(RECHECKS);
  const rechecksBySeq = new Map<number, Recheck[]>();
  for (const r of allRechecks) rechecksBySeq.set(r.seq, [...(rechecksBySeq.get(r.seq) ?? []), r]);
  const decisionBySeq = new Map(decisions.map((d) => [d.seq, d]));
  const board: BoardEntry[] = Object.values(state.tracked)
    .map((t) => {
      const d = t.calledSeq !== null ? decisionBySeq.get(t.calledSeq) : undefined;
      return {
        pool: t.pool.pool, token: t.pool.token, symbol: t.pool.symbol, name: t.pool.name,
        dex: t.pool.dex, ageMin: Math.round(ageMin(t.pool) * 10) / 10,
        score: d?.score ?? null, call: d?.call ?? null,
        reserveUsd: t.pool.reserveUsd, fdvUsd: t.pool.fdvUsd,
        volumeH1: t.pool.volumeUsd.h1, uniqueTradersH1: t.pool.txns.h1.uniqueTraders,
        priceUsd: t.pool.priceUsd, priceHistory: t.priceHistory.slice(-60),
        imageUrl: t.pool.imageUrl,
      };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.volumeH1 - a.volumeH1)
    .slice(0, 120);

  const snapshot: Snapshot = {
    generatedAt: new Date().toISOString(),
    mock: false,
    dataSource: cg.source,
    funnel: {
      seen: state.seenPools.length,
      tracked: Object.keys(state.tracked).length,
      gatedOut: state.gatedOut,
      called: decisions.length,
    },
    calls: [...decisions].reverse().slice(0, 200).map((d) => ({
      ...d, rechecks: rechecksBySeq.get(d.seq) ?? [],
    })),
    board,
    grading: {
      watch: grade(decisions, allRechecks, "WATCH"),
      avoid: grade(decisions, allRechecks, "AVOID"),
      investigate: grade(decisions, allRechecks, "INVESTIGATE"),
    },
    agent: {
      startedAt: state.startedAt, polls: state.polls,
      lastPollAt: state.lastPollAt, version: VERSION,
    },
  };
  writeFileSync(SNAPSHOT, JSON.stringify(snapshot, null, 1));
  writeFileSync(STATE, JSON.stringify(state));
}

async function main(): Promise<void> {
  mkdirSync(DATA, { recursive: true });
  const cg = new CoinGeckoClient(configFromEnv());
  const rpc = new SolanaRpc();
  const log = new DecisionLog(DECISIONS);
  const state = loadState();
  const pollSeconds = Math.max(30, parseInt(process.env.POLL_SECONDS ?? "60", 10) || 60);
  console.log(
    `Callsheet agent v${VERSION} | data source: ${cg.source} | poll ${pollSeconds}s | ` +
    `existing calls: ${readDecisions(DECISIONS).length}`,
  );
  const once = process.argv.includes("--once");
  for (;;) {
    const started = Date.now();
    try {
      await cycle(cg, rpc, log, state);
    } catch (err) {
      console.error("[cycle error]", err instanceof Error ? err.message : err);
    }
    if (once) break;
    const elapsed = (Date.now() - started) / 1000;
    await new Promise((r) => setTimeout(r, Math.max(5, pollSeconds - elapsed) * 1000));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
