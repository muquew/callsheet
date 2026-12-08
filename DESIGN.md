# Callsheet — design

**One line:** a Solana long-tail launch agent that makes timestamped calls on new tokens
(watch / investigate / avoid), publishes its reasoning, and then grades itself in public —
including every loser.

Built for the Superteam × CoinGecko "Long Tail" hackathon, AI Agents track.
Deadline: Dec 15, 2026 23:59 UTC. Judging: usefulness, CoinGecko data genuinely driving
the product, execution (runnable from README), meaningful Solana integration, design + demo.

## Why this wins on quality

Thousands of Solana tokens launch every day; almost all die within hours (verified live
2026-12-08: the newest-20 pools feed turns over in under a minute, most with <$3k reserve
and a handful of trades). Every launch tool shows you the firehose. None of them keep
score of their own calls. Callsheet's differentiator is **verifiable honesty**:

1. A published triage funnel — how many launches it saw, how many it ignored and why.
2. An append-only, hash-chained decision log — every call timestamped when made, with the
   full scoring arithmetic and the exact input figures. Entries are never edited; each
   entry carries the SHA-256 of the previous one, so tampering is detectable.
3. Self-grading against later prices at +1h / +6h / +24h, survivorship-aware: rugged and
   dead tokens stay in the stats. Hit rates per call type, median outcomes, sample sizes.
4. No fabricated anything. Before the agent has made calls, the log honestly shows none.

## Data sources (researched 2026-12-08)

### CoinGecko onchain API (primary; Analyst key being claimed)
- Base `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`.
  (Demo keys use `https://api.coingecko.com/api/v3` + `x-cg-demo-api-key`; the client
  supports both, chosen by env. The key is read from `COINGECKO_API_KEY` env only —
  never committed, never sent to the browser.)
- `GET /onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=N`
  — pools created in the past 48h, 20/page, newest first. Analyst plan: 500 RPM,
  500k calls — far more than this agent needs (~2–4 calls/min).
- `GET /onchain/networks/solana/tokens/{address}/info` — gt_score, is_honeypot,
  holder distribution, socials. (To verify with the Analyst key on day 2; the keyless
  GeckoTerminal mirror 404s this endpoint, so it is treated as key-only.)
- `GET /onchain/networks/solana/tokens/{address}/top_holders` — holder concentration.
- `GET /onchain/networks/solana/pools/{pool}` — refresh one pool for rechecks/grading.
- Pool attributes used: `address`, `name`, `pool_created_at`, `base_token_price_usd`,
  `fdv_usd`, `reserve_in_usd` (often `null` on pump.fun bonding curves — handled),
  `volume_usd{m5,h1,h6,h24}`, `transactions{...}{buys,sells,buyers,sellers,unique_traders}`,
  `price_change_percentage{...}`; relationships give base/quote token + dex id
  (`pump-fun`, `pumpswap`, `raydium`, …). Shape verified live 2026-12-08.

### Keyless fallback (dev + no-key demo)
`https://api.geckoterminal.com/api/v2/networks/solana/new_pools` serves the same pool
data without a key at ~10 calls/min. The agent uses it only when no key is configured,
polls page 1 only, and labels the data source in the snapshot. This also means a judge
can run the agent with **no key at all** and still see real data — execution points.

### Solana JSON-RPC (direct chain checks)
Public endpoint default `https://api.mainnet-beta.solana.com`, overridable via
`SOLANA_RPC_URL`. Used for what price feeds cannot show:
- Mint account → **mint authority / freeze authority** still live or revoked.
- `getTokenLargestAccounts` + `getTokenSupply` → **top-10 holder concentration**
  (excluding the pool's own vault where identifiable; labelled when approximate).
These run only on funnel survivors, so RPC volume stays tiny.

## The funnel (triage before scoring)

The agent polls new pools every 60s and tracks each pool it sees. A pool becomes
eligible for a call only when **all** gates pass (gates are published in the UI with
live counts: seen → tracked → gated out per reason → called):

| Gate | Rule | Why |
|---|---|---|
| Survival | pool age ≥ 3 min | most launches die in the first minutes |
| Quote sanity | quote token is SOL or USDC | weird-quote pairs are usually traps |
| Liquidity | reserve ≥ $5,000, or (reserve null on bonding curve AND fdv ≥ $15,000 AND volume h1 ≥ $3,000) | exit must exist |
| Breadth | unique_traders (h1) ≥ 25 | one wallet wash-trading is not a market |
| Activity | volume h1 ≥ $2,000 and buys+sells (h1) ≥ 30 | real two-sided flow |

Pools that never pass within 60 min are dropped and counted. Every pool that passes
gets exactly one call. No cherry-picking: the funnel stats are part of the product.

## Scoring model (0–100, every term from real figures)

Each term is normalized 0–1, weighted, and shown in the UI with its input figure and
formula. Unknown inputs score a labelled neutral 0.5 for that term — never invented.

| Term | Weight | Input → normalization |
|---|---|---|
| Liquidity depth | 20 | reserve_in_usd, log scale $5k→0, $250k→1 (fdv/10 fallback when reserve null, labelled) |
| Authority safety | 20 | mint authority revoked = 10, freeze authority revoked = 10 (Solana RPC) |
| Holder concentration | 15 | top-10 share: ≤20%→1, ≥60%→0, linear between (RPC / top_holders) |
| Trader breadth | 15 | unique_traders h1 log scale 25→0, 500→1; × buyer/seller balance factor |
| Volume quality | 10 | turnover = volume h1 / reserve: 0.05–1.5 healthy band →1, extremes →0 (wash/dead) |
| GT trust | 10 | gt_score/100 when token info available; honeypot flag = hard avoid |
| Survival & momentum | 10 | age survived (3→60 min) and price vs first-seen (collapse penalized) |

**Calls:** score ≥ 65 → **WATCH**; 45–64 → **INVESTIGATE**; < 45 → **AVOID**.
**Hard-avoid overrides** (any one forces AVOID regardless of score): is_honeypot;
mint authority live **and** top-10 share > 40%; price down ≥ 80% from first seen;
reserve < $1,000 at recheck. Overrides are named in the log entry.

## Decision log & self-grading

- `data/decisions.jsonl` — append-only, one JSON object per call:
  `{seq, ts, pool, token, symbol, dex, call, score, terms[], inputs{}, price_usd,
  reserve_usd, reasons[], overrides[], prev_hash, hash}`.
  `hash = sha256(prev_hash + canonical entry)`. A `verify` command recomputes the chain.
- Rechecks at +1h/+6h/+24h append to `data/rechecks.jsonl` (price, reserve, alive?).
  A token is **dead** if reserve < $500 or price down ≥ 90% from call price or pool gone.
- Grading (computed, published with sample sizes):
  - WATCH: % alive at 24h, median price change at 1h/6h/24h.
  - AVOID: % dead or down ≥ 50% at 24h (correct avoids), % that mooned anyway (misses,
    shown, not hidden).
  - INVESTIGATE: tracked separately, same outcome stats.
  - Funnel: seen / gated-out by reason / called, per day.
- The log is committed to the repo as it grows — git history + hash chain + timestamps
  are the proof the calls were made when claimed.

## Dashboard (static, no framework)

`dashboard/` is plain HTML/CSS/JS reading `data/snapshot.json` (regenerated by the agent
every cycle). Views, designed to demo in 3 minutes:
1. **Board** — latest calls + tracked launches: symbol, age, score dial, call badge,
   reserve, volume, traders, sparkline of price since first seen. Funnel counters on top.
2. **Token detail** — full scoring arithmetic term by term, input figures, authority /
   holder checks, decision-log entry, recheck outcomes, links (GeckoTerminal, Solscan).
3. **Decision log** — the append-only ledger, hash chain visible, filter by call type.
4. **Self-grading** — hit rates, median outcomes, misses, funnel stats, methodology note.
5. **Watchlist** — connect a Solana wallet (read-only, `window.solana`, no signatures)
   to pin tokens; watchlist stored in localStorage; agent calls on pinned tokens surface.
CoinGecko attribution ("Powered by CoinGecko API" / "On-chain data by GeckoTerminal")
in the footer and on data views, per requirements. Mock data (dev only) renders a loud
"MOCK DATA" banner; real snapshots never set the mock flag.

### Snapshot schema (agent → dashboard contract)
```jsonc
{
  "generated_at": "ISO", "mock": false, "data_source": "coingecko-analyst|geckoterminal-keyless",
  "funnel": {"seen": 0, "tracked": 0, "gated_out": {"survival":0,"quote":0,"liquidity":0,"breadth":0,"activity":0,"expired":0}, "called": 0},
  "calls": [ /* decision entries, newest first, with latest recheck outcome merged */ ],
  "board": [ /* tracked pools not yet called or recently called: pool, symbol, age_min, score|null, call|null, reserve_usd, volume_h1, traders_h1, price_usd, price_history[] */ ],
  "grading": {"watch": {...}, "avoid": {...}, "investigate": {...}, "by_horizon": {...}},
  "agent": {"started_at": "ISO", "polls": 0, "last_poll_at": "ISO", "version": "x.y.z"}
}
```

## Deployment proposal (free only; parent/Jason to confirm account)

- **Agent**: runs on this VM as a long-lived Node process (started Dec 9, runs through
  judging), polling every 60s, writing `data/` and regenerating the snapshot. Decision
  log committed to the local repo regularly (push when GitHub access returns).
- **Live demo link**, in order of preference:
  1. **Static host** (Cloudflare Pages / Netlify / Vercel free tier): dashboard + snapshot
     published from the VM on a schedule. Stable URL for the submission. Needs one free
     account — parent to confirm which Jason has or will create.
  2. **Cloudflare Tunnel** from the VM (Jason already uses cloudflared): works with no
     account for quick tunnels, but the URL is ephemeral — acceptable only as backup
     during the judging window, not as the submitted link if avoidable.
  3. Repo + screenshots + video carry it if no host materializes (submission allows a
     repo link for agents; we still aim for a live link).
- **Judge run**: `git clone && npm install && npm start` → dashboard on localhost with
  keyless live data; add `COINGECKO_API_KEY` in `.env` for the full Analyst path.
  README documents both. No build step required to view the dashboard.

## Honesty rules (non-negotiable)

- No fabricated calls, backdating, or log edits. Mock data is labelled in code, file
  names, and UI, and never mixed into `decisions.jsonl`.
- API key only via env; `.env` gitignored; `.env.example` documents names only.
- Every number in the UI traces to an API figure or a shown formula.
- Misses and dead tokens stay in the stats. Sample sizes always shown.

## Day plan

- **Dec 8** — design, scaffold, dashboard shell, agent skeleton (mock-labelled dev data).
- **Dec 9** — gates (API key claim, Superteam profile — parent/Jason); wire real client
  (Analyst key + keyless fallback), RPC checks, scoring v1; **agent goes live**, first
  real calls logged.
- **Dec 10–11** — dashboard complete (board/detail/log/grading), recheck+grading loop,
  wallet watchlist; iterate scoring against real outcomes.
- **Dec 12** — API-key claim deadline (parent); polish, alerts view, deploy static demo.
- **Dec 13–14** — README (setup, How CoinGecko API is used, How Solana is used),
  screenshots, fresh-clone verification, demo script.
- **Dec 15** — submit with parent (video + Superteam form), JST daytime.
