# Coingecko Long Tail — FalconOS submission

**Track:** AI agents  
**Product:** Falcon MCP Coingecko tools — `falcon_cg_*` + `falcon_cg_ask` (standalone from this repo).

## What it is

Ten `falcon_cg_*` MCP tools and `falcon_cg_ask` for Solana long-tail market observations: research, watchlist alerts, and pre-swap risk. Run standalone with **`npm run coingecko:mcp`** (stdio) or **`npm run coingecko:mcp:http`**. Docs: [`coingecko/MCP.md`](./MCP.md) (Claude Desktop + Cursor configs). Optional Devnet-only USDC transfer review is risk-gated and never touches mainnet. Falcon never holds keys or signs from these tools.

## How to run (MCP product)

```sh
npm install
npm run coingecko:mcp          # stdio — Claude Desktop / Cursor
# or: npm run coingecko:mcp:http   # http://127.0.0.1:8793/mcp
```

## CoinGecko endpoints used

| Endpoint | Used by |
| -------- | ------- |
| `GET /simple/price` | prices, watchlist |
| `GET /coins/markets` | markets, compare, research |
| `GET /coins/{id}` | mint / platform resolution |
| `GET /coins/{platform}/contract/{address}` | contract lookup |
| `GET /onchain/simple/networks/{network}/token_price/{addresses}` | onchain price |
| `GET /onchain/networks/{network}/tokens/{address}` (+ pools / info) | liquidity / pools |
| `GET /search/trending` | trending |
| `GET /rwas/list`, `GET /rwas/markets`, `GET /rwas/{id}` | tokenized stocks when exposed |

## Architecture

```mermaid
flowchart LR
  Client[Claude Desktop / Cursor / demo MCP panel]
  MCP["npm run coingecko:mcp<br/>stdio or :8793/mcp"]
  Tools[falcon_cg_* + falcon_cg_ask]
  CG[Coingecko API]
  Engine[Optional Solana read-only host]
  Devnet[Devnet USDC review<br/>test USDC not checked token]

  Client --> MCP
  MCP --> Tools
  Tools --> CG
  Tools -.-> Engine
  Tools -->|preswap verdict gates| Devnet
```

## Demo panel (MCP client showcase)

```sh
# Live (real CoinGecko): export COINGECKO_API_KEY (demo defaults to live when the key is present)
COINGECKO_DEMO_MODE=live npm run coingecko:demo
# Optional AI Context writer: export FALCON_LLM_BASE_URL, FALCON_LLM_API_KEY, FALCON_LLM_MODEL
COINGECKO_DEMO_MODE=fixture npm run coingecko:demo   # offline, illustrative fixture data
npm run coingecko:demo:record                        # video + screenshots
```

The demo’s **MCP client** panel calls `tools/list` and `tools/call falcon_cg_ask` over local `POST /mcp`.

## Local Mesh (exact steps)

Mesh is optional. When `FALCON_MESH_API_URL` is set, `ask` may auto-call allowlisted read-only Solana tools. Default Mesh listen port is **8791** (`PORT` env; not 8787).

```sh
# 1) Postgres + schema
npm --prefix mesh install
createdb falcon_mesh   # or: createdb via your local Postgres
export DATABASE_URL='postgresql://postgres@127.0.0.1:5432/falcon_mesh'
FALCON_MESH_ALLOW_SCHEMA_SETUP=1 npm --prefix mesh run init-db

# 2) Start Mesh (writes mesh/.local/operator-token; never commit it)
PORT=8791 npm --prefix mesh run dev:local
# health: curl -s http://127.0.0.1:8791/healthz
# ready:  curl -s http://127.0.0.1:8791/readyz

# 3) Demo panel against Mesh
export FALCON_MESH_API_URL=http://127.0.0.1:8791
COINGECKO_DEMO_MODE=fixture npm run coingecko:demo
# record artifacts (video + desktop/mobile screenshots):
FALCON_MESH_API_URL=http://127.0.0.1:8791 npm run coingecko:demo:record
```

When Mesh is unset, ask skips Solana suggestions with one clear note (no spam).

## Env example

Copy root `.env.example` only — never commit `.env` or real keys.

| Variable | Meaning |
| -------- | ------- |
| `COINGECKO_API_KEY` | Optional. Unset = public keyless API |
| `COINGECKO_API_TIER` | `pro` (default with key) or `demo` |
| `COINGECKO_ASK_MODE` | `fixture` / `heuristic` / `llm` / `codex` |
| `FALCON_LLM_BASE_URL` / `FALCON_LLM_API_KEY` / `FALCON_LLM_MODEL` | OpenAI-compatible planner/writer |
| `FALCON_MESH_API_URL` | Mesh base URL (e.g. `http://127.0.0.1:8791`) |
| `COINGECKO_DEMO_MODE` | `live` (default when `COINGECKO_API_KEY` is set) or `fixture` (offline illustrative data) |
| `FALCON_DEVNET_KEYPAIR` | Path to Devnet keypair JSON for e2e (never logged) |
| `PRIVY_APP_ID` | Public Privy app id only (optional Devnet wallet panel) |

Live demo mode prefers the LLM planner/writer when `FALCON_LLM_*` is set on the server; otherwise it falls back to heuristic / facts-only and surfaces `plannerMode` / `fallbackReason` in the UI. Fixture answers are labelled illustrative (banner + fixture attribution) and never claim live CoinGecko data.

## Demo artifacts

After `npm run coingecko:demo:record`:

- `coingecko/demo/artifacts/demo-fixture.webm` (~90s)
- `coingecko/demo/artifacts/demo-desktop.png`
- `coingecko/demo/artifacts/demo-mobile.png`

Recording script: compare ask → cited answer / attribution → watch alert → fixture Devnet transfer + explorer link. No keys in the UI or artifacts.

## Limitations

- Observation only — not trade clearance, not financial advice, not execution.
- Hosted Mesh Docker context is still `mesh/`, so `coingecko/` is absent from that image until the build context changes.
- Devnet transfer harness hard-refuses non-Devnet genesis and caps at 5 USDC. The gate observes the checked token (e.g. JUP), then moves **Devnet test USDC** — not that token’s mint.
- LLM planner needs `FALCON_LLM_*`; otherwise heuristic/fixture.
- Privy panel needs a real browser login; not fully testable on headless agent VMs.
- Market data can be incomplete, delayed, or wrong.

## Attribution & disclaimer

**Data by [Coingecko API](https://www.coingecko.com/en/api).**  
**Not financial advice.** Market data can be incomplete, delayed, or wrong. FalconOS does not recommend buys, sells, or holding any asset.
