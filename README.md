# FalconOS × CoinGecko Long Tail

## Superteam x CoinGecko Long Tail (AI agents)

FalconOS’s Long Tail entry is a Solana market-observation agent that plans CoinGecko tool calls, cites every figure, and never signs or broadcasts a swap. Judges: start here. Listing: [Long Tail AI agents with CoinGecko data](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/) (deadline 15 Dec 23:59 UTC).

**Built from 1 Dec 2026 onwards** (existing-project rule): the whole `coingecko/` module — typed CoinGecko client, ten `falcon_cg_*` MCP tools + `falcon_cg_ask`, research / watchlist / pre-swap flows, demo MCP client panel, and Devnet-only transfer review — is new for this hackathon. Pre-1-Dec FalconOS code is used only through allowlisted read-only Mesh interfaces.

### Setup (fresh clone)

```sh
git clone https://github.com/<OWNER>/<REPO>.git
cd <REPO>
npm ci
cp .env.example .env   # placeholders only; never commit real keys
npx playwright install chromium   # needed for coingecko:demo:smoke
npm run coingecko -- ask "is JUP OK to swap 500 dollars into?" --offline   # offline, illustrative fixture data
npm run coingecko:demo            # http://127.0.0.1:8788/ (live when COINGECKO_API_KEY is set; else fixture)
# Live demo: export COINGECKO_API_KEY, then COINGECKO_DEMO_MODE=live npm run coingecko:demo
# Optional AI writer: also export FALCON_LLM_BASE_URL, FALCON_LLM_API_KEY, FALCON_LLM_MODEL
```

Env vars are documented in [`.env.example`](.env.example) (no real keys). Optional: `COINGECKO_API_KEY` for live API; without a key the demo/CLI use labelled illustrative fixture data (not live CoinGecko responses). Never print the key.

### How CoinGecko API is used

CoinGecko data drives every answer. A typed REST client (short-TTL cache, timeouts, pro / demo / keyless) calls `simple/price`, `coins/markets`, `coins/{id}`, `coins/{platform}/contract/{address}`, onchain `token_price` / `token` / `pools` for Solana mints, `search/trending`, and `rwas/*` for tokenized stocks. `falcon_cg_ask` plans which of the ten tools to call; every figure names its endpoint. Every data view carries **Data by [CoinGecko API](https://www.coingecko.com/en/api)** and a not-financial-advice note. Endpoint table: [`coingecko/SUBMISSION.md`](coingecko/SUBMISSION.md).

### How Solana is used

Symbols and coin ids resolve to Solana mints (`platforms.solana` or onchain search). Solana tokens are read through CoinGecko’s onchain network (`network=solana`). Ask can auto-call allowlisted **read-only** Solana Mesh tools (public graph, wallet status — never write or signing tools). Optional transfer review runs on **Devnet only**: risk gate observes the checked token, then moves Devnet test USDC with an Explorer link, hard-refusing non-Devnet genesis (`FALCON_ALLOW_MAINNET` unset). Falcon never holds keys or signs from these tools. No return promises. The demo wallet prepare path persists a recoverable Devnet recipient at gitignored `coingecko/demo/demo.recipient.json` (or `FALCON_DEVNET_RECIPIENT_KEYPAIR`) so test USDC is never sent to a throwaway address.

### Screenshots

![Demo UI with offline fixture data (illustrative, not live)](coingecko/demo/artifacts/demo-desktop.png)

![Demo UI with offline fixture data (illustrative, not live)](coingecko/demo/artifacts/demo-mobile.png)

Demo video: `VIDEO_URL_TBD` (placeholder until the public upload lands). In-repo fixture recording (illustrative, not live): [`coingecko/demo/artifacts/demo-fixture.webm`](coingecko/demo/artifacts/demo-fixture.webm).

**Quick commands**
```sh
npm run coingecko:mcp            # stdio MCP — see coingecko/MCP.md
npm run coingecko:mcp:http       # http://127.0.0.1:8793/mcp
npm run coingecko:test
# export COINGECKO_API_KEY first, then:
COINGECKO_DEMO_MODE=live npm run coingecko:demo      # live CoinGecko
COINGECKO_DEMO_MODE=fixture npm run coingecko:demo   # offline, illustrative data
npm run coingecko:demo:smoke     # Playwright; requires: npx playwright install chromium
```

More detail: [`coingecko/SUBMISSION.md`](coingecko/SUBMISSION.md), [`coingecko/MCP.md`](coingecko/MCP.md). Attribution: Data by [CoinGecko API](https://www.coingecko.com/en/api). Not financial advice.
