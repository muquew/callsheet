# Callsheet

**A Solana long-tail launch agent that makes timestamped calls — and grades itself in public.**

Thousands of Solana tokens launch every day; almost all die within hours. Callsheet
watches new pools, triages them through a published funnel, scores the survivors, and
logs a call on each one (**WATCH / INVESTIGATE / AVOID**) with the full arithmetic.
Then it revisits every call at +1h, +6h and +24h and publishes its hit rate —
including every loser. The decision log is append-only and hash-chained: history
cannot be quietly edited.

Built for the Superteam × CoinGecko "Long Tail" hackathon (AI Agents track).
Design: [DESIGN.md](DESIGN.md).

## Run it

```bash
npm install
npm start          # agent: polls new Solana pools, logs calls, writes data/snapshot.json
npm run serve      # dashboard at http://localhost:4173
```

No API key needed to try it: without a key the agent uses the keyless GeckoTerminal
endpoint (slower, page 1 only) and labels the data source in the UI. For the full
path, copy `.env.example` to `.env` and add a CoinGecko Analyst API key.

```bash
npm run verify-log # recompute the decision-log hash chain
npm run mock       # DEV ONLY: labelled mock snapshot for dashboard work
```

## How CoinGecko API is used

- `GET /onchain/networks/solana/new_pools` — discovery of new launches (price, reserve,
  volume, transactions, pool creation time), polled every minute.
- `GET /onchain/networks/solana/pools/{pool}` — refresh tracked pools and grade past
  calls at +1h/+6h/+24h.
- `GET /onchain/networks/solana/tokens/{address}/info` — gt_score, honeypot flag,
  holder data for the scoring model (Analyst key).
- The key is read from the `COINGECKO_API_KEY` environment variable only; it is never
  committed and never sent to the browser. The dashboard reads agent-written snapshots.

Powered by CoinGecko API · On-chain data by GeckoTerminal.

## How Solana is used

- The subject is Solana on-chain data: every pool, token and trade figure comes from
  Solana DEXes (pump.fun, PumpSwap, Raydium, …) via CoinGecko's onchain API.
- Direct Solana JSON-RPC checks price feeds cannot show: mint/freeze authority state
  from the mint account, and top-10 holder concentration
  (`getTokenLargestAccounts` + `getTokenSupply`).
- The dashboard watchlist connects a Solana wallet read-only (`window.solana`,
  public key only — no signatures, no transactions) to pin tokens locally.

## Honesty rules

- No fabricated calls or backdating. Mock data is labelled in code and UI and never
  enters `data/decisions.jsonl`.
- Dead and rugged tokens stay in the grading stats. Sample sizes are always shown.
- Unknown inputs score a labelled neutral — never invented.

Not financial advice. Calls are research notes, graded in public.
