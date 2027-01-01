# Migration from model-analysis-tools

The private [zotoio/model-analysis-tools](https://github.com/zotoio/model-analysis-tools) repository remains the source for:

- `site/` — analysis.botz.ai hosted UI, IAM, platform API
- Docker/deploy, private data, internal prompts
- Agent plugin sync into `zoto-agents` (skills, hooks, MCP config)
- Eval system under `evals/` and `.zoto/eval-system/`

## Moved to `@zotoio/botz-model-analysis-cli`

| Area | Paths |
|------|--------|
| CLI entry | `bin/botz-analysis.mjs`, `bin/model-analysis.mjs`, `src/cli-main.mjs` |
| Shared library | `src/*.mjs` (OAuth client, catalog, hosted eval, agent runtime, MCP server library) |
| Local MCP | `mcp/server.mjs`, `mcp.json`, `mcp.local.json` |
| Harness assets | `skills/*` (prompt-suite skills + theme packs), `hooks/*`, `assets/` |
| Tests | `tests/hooks`, `tests/metrics`, `tests/plugin`, fixtures (not site IAM tests) |

## Left in model-analysis-tools

| Area | Reason |
|------|--------|
| `site/` | Hosted production surface |
| `tools/`, `scripts/` (marketplace sync, site screenshots, ADT quant) | Internal or server-adjacent |
| `evals/`, `.zoto/` | Plugin eval system |
| `prompt-suites/` (live data) | Workspace output, not shipped in npm |
| `Dockerfile` | Server image |
| `.agents/` source skills | Synced into `.cursor/` for plugin development |

## Consumer changes

- **npm / botz:** depend on `@zotoio/botz-model-analysis-cli` instead of vendoring `bin/model-analysis.mjs` from the private repo.
- **Plugin marketplace:** `zoto-agents` continues to snapshot from model-analysis-tools until that repo's PR switches to depending on this package (thin wrapper or removed duplicate `bin/`).
- **Auth:** set `BOTZ_AUTH_TOKEN` when using the unified botz CLI; standalone users keep `model-analysis login`.

## Verify nothing secret shipped

This repo runs `pnpm check:leakage` in CI (ported from botz-mcp-swarm-cli). No `.env` files, PEM keys, or provider token literals are committed. Public endpoints such as `https://analysis.botz.ai` are intentional.