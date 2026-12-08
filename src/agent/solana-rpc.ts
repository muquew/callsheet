// Direct Solana JSON-RPC checks: mint/freeze authority and holder concentration.
// Read-only. Public endpoint by default; override with SOLANA_RPC_URL.

export class SolanaRpc {
  private url: string;
  private id = 0;

  constructor(url = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com") {
    this.url = url;
  }

  private async call(method: string, params: unknown[]): Promise<any> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Solana RPC ${method} -> HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`Solana RPC ${method}: ${json.error.message ?? "error"}`);
    return json.result;
  }

  /** Mint + freeze authority state from the mint account (jsonParsed). */
  async authorities(mint: string): Promise<{
    mintAuthorityRevoked: boolean | null;
    freezeAuthorityRevoked: boolean | null;
  }> {
    try {
      const result = await this.call("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
      const info = result?.value?.data?.parsed?.info;
      if (!info) return { mintAuthorityRevoked: null, freezeAuthorityRevoked: null };
      return {
        mintAuthorityRevoked: info.mintAuthority === null,
        freezeAuthorityRevoked: info.freezeAuthority === null,
      };
    } catch {
      return { mintAuthorityRevoked: null, freezeAuthorityRevoked: null };
    }
  }

  /**
   * Top-10 holder share of supply (%). Largest accounts include pool vaults /
   * bonding-curve accounts, so this is an upper bound on insider concentration;
   * the note travels with the figure wherever it is shown.
   */
  async top10SharePct(mint: string): Promise<{ pct: number | null; note: string | null }> {
    // getTokenLargestAccounts is heavily rate-limited on the public endpoint
    // (429s observed 2026-12-08): retry twice with spacing, then give up and
    // let the term score labelled-neutral. With an Analyst key, CoinGecko
    // top_holders is the primary source and this is the cross-check.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 2_000 * attempt));
        const [largest, supply] = await Promise.all([
          this.call("getTokenLargestAccounts", [mint]),
          this.call("getTokenSupply", [mint]),
        ]);
        const total = parseFloat(supply?.value?.uiAmountString ?? "0");
        const accounts: any[] = largest?.value ?? [];
        if (!total || accounts.length === 0) return { pct: null, note: null };
        const top10 = accounts
          .slice(0, 10)
          .reduce((s, a) => s + parseFloat(a.uiAmountString ?? "0"), 0);
        return {
          pct: Math.min(100, (top10 / total) * 100),
          note: "top-10 includes pool/bonding-curve vaults (upper bound)",
        };
      } catch {
        if (attempt === 2) return { pct: null, note: null };
      }
    }
    return { pct: null, note: null };
  }
}
