// Shared types: agent <-> dashboard contract. See DESIGN.md for the model.

export type Call = "WATCH" | "INVESTIGATE" | "AVOID";
export type DataSource = "coingecko-analyst" | "coingecko-demo" | "geckoterminal-keyless";

export interface PoolSnapshot {
  pool: string; // pool address
  token: string; // base token mint address
  symbol: string;
  name: string;
  dex: string;
  quoteSymbol: string;
  poolCreatedAt: string; // ISO
  priceUsd: number | null;
  fdvUsd: number | null;
  reserveUsd: number | null; // null on bonding curves
  volumeUsd: { m5: number; h1: number; h6: number; h24: number };
  txns: {
    h1: { buys: number; sells: number; buyers: number; sellers: number; uniqueTraders: number };
    h24: { buys: number; sells: number; buyers: number; sellers: number; uniqueTraders: number };
  };
  priceChangePct: { m5: number; h1: number; h6: number; h24: number };
  imageUrl: string | null;
}

export interface Enrichment {
  mintAuthorityRevoked: boolean | null; // null = unknown
  freezeAuthorityRevoked: boolean | null;
  top10SharePct: number | null; // % of supply held by top 10 accounts
  holderCount: number | null;
  gtScore: number | null; // GeckoTerminal trust score 0-100
  isHoneypot: boolean | null;
  notes: string[]; // e.g. "top-10 includes pool vault (approx.)"
}

export interface ScoreTerm {
  key: string;
  label: string;
  weight: number;
  value: number; // 0..1 normalized
  points: number; // weight * value
  input: string; // human-readable input figure, e.g. "reserve $42,310"
  formula: string; // how the figure maps to value
  unknown?: boolean; // input unavailable -> neutral 0.5, labelled
}

export interface Decision {
  seq: number;
  ts: string; // ISO, when the call was made
  pool: string;
  token: string;
  symbol: string;
  name: string;
  dex: string;
  call: Call;
  score: number; // 0..100
  terms: ScoreTerm[];
  inputs: {
    priceUsd: number | null;
    reserveUsd: number | null;
    fdvUsd: number | null;
    volumeH1: number;
    uniqueTradersH1: number;
    poolAgeMin: number;
    enrichment: Enrichment;
  };
  reasons: string[];
  overrides: string[];
  prevHash: string;
  hash: string;
}

export interface Recheck {
  seq: number; // decision seq this recheck belongs to
  ts: string;
  horizonH: number; // 1 | 6 | 24
  priceUsd: number | null;
  reserveUsd: number | null;
  alive: boolean;
  priceChangePctFromCall: number | null;
}

export interface BoardEntry {
  pool: string;
  token: string;
  symbol: string;
  name: string;
  dex: string;
  ageMin: number;
  score: number | null;
  call: Call | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  volumeH1: number;
  uniqueTradersH1: number;
  priceUsd: number | null;
  priceHistory: { ts: string; priceUsd: number }[];
  imageUrl: string | null;
}

export interface GradeBucket {
  calls: number;
  graded24h: number;
  alive24hPct: number | null;
  medianChange1hPct: number | null;
  medianChange6hPct: number | null;
  medianChange24hPct: number | null;
  deadOrDown50Pct: number | null; // for AVOID correctness
  moonedPct: number | null; // up >= 200% at 24h (misses for AVOID, wins for WATCH)
}

export interface Snapshot {
  generatedAt: string;
  mock: boolean;
  dataSource: DataSource;
  funnel: {
    seen: number;
    tracked: number;
    gatedOut: Record<string, number>;
    called: number;
  };
  calls: (Decision & { rechecks: Recheck[] })[];
  board: BoardEntry[];
  grading: { watch: GradeBucket; avoid: GradeBucket; investigate: GradeBucket };
  agent: { startedAt: string; polls: number; lastPollAt: string | null; version: string };
}
