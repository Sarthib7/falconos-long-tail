# Falcon Coingecko MCP (product surface)

The product is the **`falcon_cg_*` MCP tools** plus **`falcon_cg_ask`**. Run them standalone from this repo with one command — no Mesh required for Coingecko observations.

## One command

Requires **Node.js 24+** (runs `coingecko/mcp-stdio.ts` directly).

```sh
npm install
npm run coingecko:mcp
```

That starts an MCP JSON-RPC server on **stdio** (Claude Desktop / Cursor stdio).
HTTP (for browsers or HTTP MCP clients):

```sh
npm run coingecko:mcp:http
# → http://127.0.0.1:8793/mcp
```

Smoke:

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | npm run -s coingecko:mcp
```

## Claude Desktop

Add to `claude_desktop_config.json` (use your absolute clone path):

```json
{
  "mcpServers": {
    "falcon-coingecko": {
      "command": "node",
      "args": ["/ABS/PATH/TO/FalconOS/coingecko/mcp-stdio.ts"],
      "env": {
        "COINGECKO_ASK_MODE": "heuristic"
      }
    }
  }
}
```

Optional live Coingecko / LLM (server-side only; never put keys in chat):

```json
{
  "mcpServers": {
    "falcon-coingecko": {
      "command": "node",
      "args": ["/ABS/PATH/TO/FalconOS/coingecko/mcp-stdio.ts"],
      "env": {
        "COINGECKO_API_KEY": "your_coingecko_api_key_here",
        "COINGECKO_API_TIER": "pro",
        "FALCON_LLM_BASE_URL": "https://api.openai.com/v1",
        "FALCON_LLM_API_KEY": "your_llm_api_key_here",
        "FALCON_LLM_MODEL": "gpt-4.1-mini",
        "COINGECKO_ASK_MODE": "llm"
      }
    }
  }
}
```

Restart Claude Desktop. Call `falcon_cg_ask` with:

```json
{
  "question": "Is JUP OK to swap 500 dollars into, and how does it compare to BONK?"
}
```

## Cursor

**Stdio** (project or user MCP settings):

```json
{
  "mcpServers": {
    "falcon-coingecko": {
      "command": "node",
      "args": ["/ABS/PATH/TO/FalconOS/coingecko/mcp-stdio.ts"],
      "env": {
        "COINGECKO_ASK_MODE": "heuristic"
      }
    }
  }
}
```

**HTTP** (after `npm run coingecko:mcp:http`):

```json
{
  "mcpServers": {
    "falcon-coingecko": {
      "url": "http://127.0.0.1:8793/mcp"
    }
  }
}
```

## Full Falcon MCP (Rust → Mesh)

The hosted/all-tools Rust adapter remains `mcp-rust/` (`sh scripts/run-mcp-rust.sh` with Mesh). It also exposes `falcon_cg_*` via Mesh. For the **Coingecko Long Tail product demo**, prefer `npm run coingecko:mcp` — one process, Coingecko tools only.

## Tools

| Tool | Notes |
| ---- | ----- |
| `falcon_cg_simple_price` | Simple price |
| `falcon_cg_coin_markets` | Markets rows |
| `falcon_cg_coin_by_contract` | By Solana mint |
| `falcon_cg_onchain_token` | Onchain pools |
| `falcon_cg_trending` | Trending |
| `falcon_cg_tokenized_stocks` | RWA / tokenized stocks when exposed |
| `falcon_cg_token_research` | Research report |
| `falcon_cg_watchlist_monitor` | Threshold alerts |
| `falcon_cg_preswap_risk` | Pre-swap observational risk |
| `falcon_cg_ask` | Planner + cited answer |

**Data by [Coingecko API](https://www.coingecko.com/en/api). Not financial advice.**
