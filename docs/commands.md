# Commands

Invocation names:

| Install | Example |
|---------|---------|
| `model-analysis` | `model-analysis generate --theme …` |
| `botz-analysis` | `botz-analysis themes` |
| `botz analysis` (`BOTZ_PLUGIN=analysis`) | `botz analysis run --suite …` |

## Parity table

| Command | Flags (summary) | Notes |
|---------|-----------------|-------|
| `themes` | — | List bundled + workspace theme packs (same as `themes list`) |
| `themes list` | `--hosted`, `--site` | `--hosted` lists from `GET /api/themes` (auth) |
| `themes create` | `--name`, `--from-file`, `--model`, `--runtime`, `--reasoning-effort`, `--force`, `--site` | `POST /api/themes` on analysis.botz.ai |
| `themes show <id>` | `--site` | `GET /api/themes/:id`; falls back to local pack |
| `library` | `--site` | `GET /api/library` (suite library index) |
| `library show <suite-id>` | `--site` | `GET /api/library/suites/:id` |
| `roots` | — | Toolkit/workspace paths |
| `suites` | — | List `prompt-suites/suites/*.json` |
| `suites show <id>` | `--site` | Alias for `library show` |
| `results` | — | List result summaries (no bodies) |
| `transcripts` | — | Cursor transcript tool-usage summary |
| `design` | `--theme`, `--type`, `--count`, `--mcp-server`, `--write`, `--out`, `--model`, `--runtime` | Scenario design |
| `generate` | `--theme`, `--size`, `--count`, `--domain-focus`, … | Suite generation |
| `execute` | `--suite`, `--model`, `--models` (repeat), `--limit`, `--runtime`, `--reasoning-effort`, `--hosted`, `--judge-model`, `--eval-engine`, `--site` | Default runner **grok-4.7** (high). Multiple `--models` share one `run_group_id` locally; `--hosted` uses `POST /api/execute` (PR #22). Judge/engine overrides are **admin-only** on the server. |
| `run` | same as `execute` | **Alias** for botz `analysis run` |
| `score` | `--results`, `--run-dir`, `--write`, `--adjudicator-mode` | Deterministic metrics |
| `compare` | `--results` (repeat), `--allow-untrusted`, `--out-json`, `--out-md` | Compare two+ runs |
| `eval` | `--results`, `--dry-run`, `--write`, `--max-calls`, `--engine`, `--judge-model` | Headline judge |
| `jev` | same as `eval` | Legacy alias |
| `login` | `--site`, `--no-browser` | OAuth PKCE |
| `logout` | `--site` | Clear stored tokens |
| `whoami` | `--site` | Session info |
| `mcp` | `--http`, `--port` | Local stdio/HTTP MCP server |

Runtimes for `design`, `generate`, `execute`: `cloud`, `sdk-cloud`, `local`, `sdk`.

## MCP tools (hosted parity)

| Tool | Hosted API |
|------|------------|
| `create_theme_pack` | `POST /api/themes` |
| `show_theme_pack` | `GET /api/themes/:id` |
| `get_suite_library` | `GET /api/library` |
| `show_suite_library_entry` | `GET /api/library/suites/:id` |
| `execute_suite` | `hosted: true` → `POST /api/execute`; `models: [...]` for multi-model |

## Upstream dependency

Library UI, multi-model execute, and theme creation are being added in [model-analysis-tools PR #22](https://github.com/zotoio/model-analysis-tools/pull/22) (`cursor/suite-library-model-selection-0e3c`). **POST /api/themes** for `themes create` is specified there but may land in a follow-up commit on that branch — point `--site` at a build that includes it until production is updated.

## Auth precedence

1. `BOTZ_AUTH_TOKEN`
2. stdout of `botz auth token` (non-zero exit ignored)
3. OAuth tokens from `model-analysis login` (keyring or `~/.config/model-analysis/credentials.enc`)