import type { DataSource, PoolSnapshot } from "../shared/types.js";

// CoinGecko onchain client with three modes:
//  - Analyst/Pro key  -> pro-api.coingecko.com + x-cg-pro-api-key (full endpoints)
//  - Demo key         -> api.coingecko.com + x-cg-demo-api-key
//  - No key           -> keyless GeckoTerminal mirror, page 1 only, slower
// The key comes from env only and is never logged or sent to the browser.

export interface ClientConfig {
  apiKey: string | null;
  keyType: "pro" | "demo";
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  return {
    apiKey: env.COINGECKO_API_KEY?.trim() || null,
    keyType: env.COINGECKO_KEY_TYPE === "demo" ? "demo" : "pro",
  };
}

export function dataSourceOf(cfg: ClientConfig): DataSource {
  if (!cfg.apiKey) return "geckoterminal-keyless";
  return cfg.keyType === "demo" ? "coingecko-demo" : "coingecko-analyst";
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};
const num0 = (v: unknown): number => num(v) ?? 0;

interface RawPool {
  attributes: Record<string, any>;
  relationships?: Record<string, { data?: { id?: string } }>;
}

function mapPool(raw: RawPool, included: Map<string, any>): PoolSnapshot {
  const a = raw.attributes;
  const rel = (k: string) => raw.relationships?.[k]?.data?.id ?? "";
  const stripNet = (id: string) => id.replace(/^solana_/, "");
  const baseId = rel("base_token");
  const quoteId = rel("quote_token");
  const base = included.get(baseId)?.attributes ?? {};
  const quote = included.get(quoteId)?.attributes ?? {};
  const name: string = a.name ?? "";
  const symbolFromName = name.split("/")[0]?.trim() ?? "";
  const tx = (w: string) => {
    const t = a.transactions?.[w] ?? {};
    return {
      buys: num0(t.buys), sells: num0(t.sells),
      buyers: num0(t.buyers), sellers: num0(t.sellers),
      uniqueTraders: num0(t.unique_traders),
    };
  };
  return {
    pool: a.address,
    token: stripNet(baseId) || base.address || "",
    symbol: base.symbol || symbolFromName || "?",
    name: base.name || symbolFromName || "Unknown",
    dex: rel("dex") || "unknown",
    quoteSymbol: quote.symbol || name.split("/")[1]?.trim() || "?",
    poolCreatedAt: a.pool_created_at,
    priceUsd: num(a.base_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    reserveUsd: num(a.reserve_in_usd),
    volumeUsd: {
      m5: num0(a.volume_usd?.m5), h1: num0(a.volume_usd?.h1),
      h6: num0(a.volume_usd?.h6), h24: num0(a.volume_usd?.h24),
    },
    txns: { h1: tx("h1"), h24: tx("h24") },
    priceChangePct: {
      m5: num0(a.price_change_percentage?.m5), h1: num0(a.price_change_percentage?.h1),
      h6: num0(a.price_change_percentage?.h6), h24: num0(a.price_change_percentage?.h24),
    },
    imageUrl: base.image_url ?? null,
  };
}

export class CoinGeckoClient {
  private cfg: ClientConfig;
  private lastCallAt = 0;
  callsMade = 0;

  constructor(cfg: ClientConfig) {
    this.cfg = cfg;
  }

  get source(): DataSource {
    return dataSourceOf(this.cfg);
  }
  get hasKey(): boolean {
    return this.cfg.apiKey !== null;
  }

  private base(): string {
    if (!this.cfg.apiKey) return "https://api.geckoterminal.com/api/v2";
    return this.cfg.keyType === "demo"
      ? "https://api.coingecko.com/api/v3/onchain"
      : "https://pro-api.coingecko.com/api/v3/onchain";
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { accept: "application/json" };
    if (this.cfg.apiKey) {
      h[this.cfg.keyType === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key"] = this.cfg.apiKey;
    }
    return h;
  }

  private async get(path: string): Promise<any> {
    // Keyless mirror is ~10 calls/min: space calls out. With a key (500 RPM
    // Analyst) a small gap is still polite and keeps us far under the cap.
    const minGapMs = this.cfg.apiKey ? 250 : 6_500;
    const wait = this.lastCallAt + minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCallAt = Date.now();
    this.callsMade++;
    const res = await fetch(this.base() + path, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      const err = new Error(`CoinGecko ${path} -> HTTP ${res.status}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  /** Newest Solana pools. Keyless mode: page 1 only (rate limit). */
  async newPools(pages = 3): Promise<PoolSnapshot[]> {
    const maxPages = this.cfg.apiKey ? pages : 1;
    const out: PoolSnapshot[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const json = await this.get(
        `/networks/solana/new_pools?include=base_token,quote_token,dex&page=${page}`,
      );
      const included = new Map<string, any>((json.included ?? []).map((i: any) => [i.id, i]));
      for (const raw of json.data ?? []) out.push(mapPool(raw, included));
    }
    return out;
  }

  async poolByAddress(pool: string): Promise<PoolSnapshot | null> {
    try {
      const json = await this.get(
        `/networks/solana/pools/${pool}?include=base_token,quote_token,dex`,
      );
      const included = new Map<string, any>((json.included ?? []).map((i: any) => [i.id, i]));
      return json.data ? mapPool(json.data, included) : null;
    } catch (err) {
      // Only a 404 means the pool is gone. Rate limits / network errors must
      // propagate so callers retry later instead of grading a token dead.
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  /** gt_score / honeypot / holder distribution. Key-only endpoint; null without key. */
  async tokenInfo(token: string): Promise<{ gtScore: number | null; isHoneypot: boolean | null; holderCount: number | null } | null> {
    if (!this.cfg.apiKey) return null;
    try {
      const json = await this.get(`/networks/solana/tokens/${token}/info`);
      const a = json.data?.attributes ?? {};
      return {
        gtScore: num(a.gt_score),
        isHoneypot: typeof a.is_honeypot === "boolean" ? a.is_honeypot : null,
        holderCount: num(a.holders?.count ?? a.holder_count),
      };
    } catch {
      return null;
    }
  }
}
