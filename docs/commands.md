# Commands

Invocation names:

| Install | Example |
|---------|---------|
| `model-analysis` | `model-analysis generate --theme …` |
| `botz-analysis` | `botz-analysis themes` |
| `botz analysis` (`BOTZ_PLUGIN=analysis`) | `botz analysis run --suite …` |

## Theme packs (PR #22 contract)

Aligned with [model-analysis-tools](https://github.com/zotoio/model-analysis-tools) commit `cc58c00`:

| Command | Hosted API |
|---------|------------|
| `themes` | Lists bundled packs locally; add `--hosted` for `GET /api/themes` |
| `themes show <id>` | `GET /api/theme-packs/:id` (falls back to bundled pack) |
| `themes create` | `POST /api/themes` |

`themes create` flags (CLI overrides `--from-file spec.json`):

- `--name <name>` (required)
- `--id <id>`
- `--description <text>`
- `--domain-focus <text>`
- `--categories <list>` (comma- or semicolon-separated, or JSON array in spec file)
- `--classifiers <list>`
- `--risk-posture <text>`
- `--languages <list>`
- `--task-families <list>`
- `--difficulty <text>`
- `--source <text>`
- `--starter capability|safety`
- `--from-file spec.json`
- `--model <slug>` — default **grok-4.7**
- `--runtime cloud|sdk-cloud|local|sdk` — default **cloud**
- `--force`
- `--site <url>` — optional API origin (this package only)

The hosted request always includes `model`, `runtime`, and `reasoning_effort`. Defaults match the private CLI: **grok-4.7**, **cloud**, **high** reasoning effort (`MODEL_ANALYSIS_REASONING_EFFORT` can override the latter).

### Example

```bash
botz-analysis themes create \
  --name "Retail policy ladder" \
  --id retail-policy \
  --domain-focus "e-commerce returns" \
  --starter safety \
  --model grok-4.7 \
  --runtime cloud
```

## Parity table

| Command | Flags (summary) | Notes |
|---------|-----------------|-------|
| `library` | `--site` | `GET /api/library` |
| `library show <suite-id>` | `--site` | `GET /api/library/suites/:id` |
| `roots` | — | Toolkit/workspace paths |
| `suites` | — | List local `prompt-suites/suites/*.json` |
| `suites show <id>` | `--site` | Alias for `library show` |
| `results` | — | List result summaries (no bodies) |
| `transcripts` | — | Cursor transcript tool-usage summary |
| `generate` | `--theme`, `--size`, `--count`, `--domain-focus`, `--model`, `--runtime`, `--site` | `POST /api/generate` |
| `execute` | `--suite`, `--model`, `--models` (repeat), `--limit`, `--runtime`, `--reasoning-effort`, `--judge-model`, `--eval-engine`, `--site` | `POST /api/execute`. Default runner **grok-4.7** (high). Judge/engine overrides are **admin-only** on the server. |
| `run` | same as `execute` | **Alias** for botz `analysis run` |
| `score` | `--results`, `--run-dir`, `--write`, `--adjudicator-mode` | Deterministic metrics |
| `compare` | `--results` (repeat), `--allow-untrusted`, `--out-json`, `--out-md` | Compare two+ runs |
| `eval` | `--results`, `--dry-run`, `--write`, `--max-calls`, `--engine`, `--judge-model`, `--hosted` | Local results file judge, or `--hosted` → `POST /api/jev` |
| `jev` | same as `eval` | Legacy alias |
| `login` | `--site`, `--no-browser` | OAuth PKCE |
| `logout` | `--site` | Clear stored tokens |
| `whoami` | `--site` | Session info |
| `mcp` | `--http`, `--port` | Local stdio/HTTP MCP server |

## MCP tools (hosted parity)

| Tool | Hosted API |
|------|------------|
| `create_theme_pack` | `POST /api/themes` (same JSON fields as `themes create`) |
| `show_theme_pack` | `GET /api/theme-packs/:id` |
| `get_suite_library` | `GET /api/library` |
| `show_suite_library_entry` | `GET /api/library/suites/:id` |
| `execute_suite` | `POST /api/execute`; `models: [...]` for multi-model |

## Upstream dependency

Library UI, multi-model execute, and theme creation ship in [model-analysis-tools PR #22](https://github.com/zotoio/model-analysis-tools/pull/22) (`cursor/suite-library-model-selection-0e3c`, commit `cc58c00`). Point `--site` at a deployment that includes that branch until production catches up.

## Auth precedence

1. `BOTZ_AUTH_TOKEN`
2. stdout of `botz auth token` (non-zero exit ignored)
3. OAuth tokens from `model-analysis login` (keyring or `~/.config/model-analysis/credentials.enc`)