# FalconOS × Coingecko (Long Tail)

Typed Coingecko client, `falcon_cg_*` MCP tools, ask agent, fixture demo, and Devnet-only transfer review.

See **[SUBMISSION.md](./SUBMISSION.md)** for the hackathon write-up: architecture, endpoints, Mesh steps, env, limitations, attribution.

```sh
npm install
npm run coingecko:mcp                                    # product: MCP stdio
npm run coingecko -- ask "research WIF" --offline        # offline, illustrative fixture data
# Live demo (real CoinGecko responses): export COINGECKO_API_KEY, then:
COINGECKO_DEMO_MODE=live npm run coingecko:demo
# Optional AI Context writer: export FALCON_LLM_BASE_URL, FALCON_LLM_API_KEY, FALCON_LLM_MODEL
COINGECKO_DEMO_MODE=fixture npm run coingecko:demo       # offline, illustrative data
```

See **[MCP.md](./MCP.md)** for Claude Desktop / Cursor configs. With `COINGECKO_API_KEY` set, the demo defaults to live; unset falls back to fixture. Live mode uses the LLM planner/writer when `FALCON_LLM_*` is configured (otherwise heuristic / facts-only). The Devnet risk gate observes the checked token, then moves **test USDC** — not that token.
