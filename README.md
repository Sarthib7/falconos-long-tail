# FalconOS × CoinGecko Long Tail

A Solana market-observation agent built on the CoinGecko API: ten `falcon_cg_*` MCP tools plus a `falcon_cg_ask` planner that researches long-tail mints, monitors watchlists, and issues pre-swap risk verdicts. Every figure cites its endpoint. The agent never holds keys and never signs or broadcasts a swap.

Entry for [Superteam x CoinGecko Long Tail (AI agents)](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/).

## Demo video (83 seconds)

<video src="https://raw.githubusercontent.com/Sarthib7/falconos-long-tail/main/coingecko/demo/artifacts/demo-fixture.mp4" controls muted playsinline width="720"></video>

If the player does not render: [watch the demo here](https://github.com/Sarthib7/falconos-long-tail/blob/main/coingecko/demo/artifacts/demo-fixture.mp4). Recorded in fixture mode (deterministic, labelled illustrative data, not live); the same panel runs against live CoinGecko when `COINGECKO_API_KEY` is set.

![Demo UI: MCP client panel, ask agent, research flows, Devnet transfer review](coingecko/demo/artifacts/demo-desktop.png)

## Setup (fresh clone)

```sh
git clone https://github.com/Sarthib7/falconos-long-tail.git
cd falconos-long-tail
npm ci
cp .env.example .env   # placeholders only; never commit real keys
npm run coingecko -- ask "is JUP OK to swap 500 dollars into?" --offline   # offline, illustrative fixture data
npm run coingecko:demo            # http://127.0.0.1:8788/
# Live demo: export COINGECKO_API_KEY, then COINGECKO_DEMO_MODE=live npm run coingecko:demo
# Optional AI writer: also export FALCON_LLM_BASE_URL, FALCON_LLM_API_KEY, FALCON_LLM_MODEL
```

Test suite: `npm run coingecko:test` (114 passing, 1 skipped at submission). Browser smoke test needs `npx playwright install chromium` first.

Env vars are documented in [`.env.example`](.env.example) (no real keys). Without `COINGECKO_API_KEY` the demo and CLI use labelled illustrative fixture data, not live CoinGecko responses. Never print the key.

## What the agent does

- **Research** (`falcon_cg_token_research`): market data, onchain liquidity, and pool evidence for a Solana mint, assembled into a cited brief.
- **Pre-swap risk** (`falcon_cg_preswap_risk`): verdicts like `LOW_CONCERN` with reserve depth, volume, and pool count. Fails closed to `INSUFFICIENT_DATA` when evidence is thin instead of guessing.
- **Watchlist monitoring** (`falcon_cg_watchlist_monitor`): tracked mints with price and liquidity movement.
- **Tokenized stocks** (`falcon_cg_tokenized_stocks`): CoinGecko RWA endpoints for xStocks and similar assets.
- **Ask planner** (`falcon_cg_ask`): natural-language questions are planned into the right tool calls; every figure in the answer names its endpoint.

## How CoinGecko API is used

CoinGecko data drives every answer. A typed REST client (short-TTL cache, timeouts, pro / demo / keyless) calls `simple/price`, `coins/markets`, `coins/{id}`, `coins/{platform}/contract/{address}`, onchain `token_price` / `token` / `pools` for Solana mints, `search/trending`, and `rwas/*` for tokenized stocks. `falcon_cg_ask` plans which of the ten tools to call; every figure names its endpoint. Every data view carries **Data by [CoinGecko API](https://www.coingecko.com/en/api)** and a not-financial-advice note. Endpoint table: [`coingecko/SUBMISSION.md`](coingecko/SUBMISSION.md).

## How Solana is used

Symbols and coin ids resolve to Solana mints (`platforms.solana` or onchain search). Solana tokens are read through CoinGecko's onchain network (`network=solana`). Ask can auto-call allowlisted **read-only** Solana Mesh tools (public graph, wallet status; never write or signing tools). Optional transfer review runs on **Devnet only**: the risk gate observes the checked token, then moves Devnet test USDC with an Explorer link, hard-refusing non-Devnet genesis (`FALCON_ALLOW_MAINNET` unset). Falcon never holds keys or signs from these tools. No return promises. The demo wallet prepare path persists a recoverable Devnet recipient at gitignored `coingecko/demo/demo.recipient.json` (or `FALCON_DEVNET_RECIPIENT_KEYPAIR`) so test USDC is never sent to a throwaway address.

## Built for this hackathon

**Built from 1 Dec 2026 onwards** (existing-project rule): the whole `coingecko/` module (typed CoinGecko client, ten `falcon_cg_*` MCP tools + `falcon_cg_ask`, research / watchlist / pre-swap flows, demo MCP client panel, and Devnet-only transfer review) is new for this hackathon. Pre-1-Dec FalconOS code is used only through allowlisted read-only Mesh interfaces.

## Quick commands

```sh
npm run coingecko:mcp            # stdio MCP, see coingecko/MCP.md
npm run coingecko:mcp:http       # http://127.0.0.1:8793/mcp
npm run coingecko:test
# export COINGECKO_API_KEY first, then:
COINGECKO_DEMO_MODE=live npm run coingecko:demo      # live CoinGecko
COINGECKO_DEMO_MODE=fixture npm run coingecko:demo   # offline, illustrative data
npm run coingecko:demo:smoke     # Playwright; requires: npx playwright install chromium
```

More detail: [`coingecko/SUBMISSION.md`](coingecko/SUBMISSION.md), [`coingecko/MCP.md`](coingecko/MCP.md). Attribution: Data by [CoinGecko API](https://www.coingecko.com/en/api). Not financial advice.
