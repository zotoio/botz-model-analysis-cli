# @zotoio/botz-model-analysis-cli

Public CLI for the [Model Analysis Tools](https://analysis.botz.ai) prompt-suite harness: list theme packs, design scenarios, generate suites, execute them on eval models, score, compare, and run the Jev eval engine locally.

This package is the extracted CLI + shared client/runtime from [zotoio/model-analysis-tools](https://github.com/zotoio/model-analysis-tools). The hosted site, IAM, and private platform data stay in that repository.

## Install

```bash
pnpm add -g @zotoio/botz-model-analysis-cli
# or
npm install -g @zotoio/botz-model-analysis-cli
```

With the unified [botz CLI](https://github.com/zotoio/botz-cli):

```bash
botz plugins install analysis
```

## Quick start

```bash
model-analysis login --site https://analysis.botz.ai
model-analysis themes
model-analysis themes create --name my-pack --from-file ./spec.json --model grok-4.7 --runtime cloud
model-analysis library
model-analysis library show <suite-id>
model-analysis generate --theme classifier-safety --size small --model grok-4.7 --runtime cloud
model-analysis execute --suite classifier-safety-general-small-v1 --models grok-4.7 --limit 4
model-analysis execute --suite <id> --hosted --models grok-4.7 composer-2.5
model-analysis score --results prompt-suites/results/<run>.json
model-analysis compare --results <a.json> --results <b.json>
model-analysis eval --results <run>.json --dry-run
```

`run` is an alias for `execute`. When dispatched as `botz analysis …`, help text uses that name.

## Authentication

| Method | When |
|--------|------|
| `BOTZ_AUTH_TOKEN` | Unified botz CLI / CI |
| `botz auth token` on `PATH` | Same, when the env var is unset |
| `model-analysis login` | Standalone installs (browser GitHub SSO + PKCE to `analysis.botz.ai`) |
| `~/.config/model-analysis/credentials.enc` or OS keyring | Stored OAuth tokens from `login` |

## Configuration

- `MODEL_ANALYSIS_ROOT` — package root (set automatically when installed via npm).
- `MODEL_ANALYSIS_WORKSPACE` — project directory containing `prompt-suites/` (defaults to cwd).
- `MODEL_ANALYSIS_SITE` / `ANALYSIS_SITE` — OAuth/API origin (default `https://analysis.botz.ai`).
- `CURSOR_API_KEY` — required for local/cloud generation when not using hosted agent chat.

See [docs/commands.md](docs/commands.md) for the full command parity table and [docs/migration-from-model-analysis-tools.md](docs/migration-from-model-analysis-tools.md) for the split from the private monorepo.

### Hosted API parity (model-analysis-tools PR [#22](https://github.com/zotoio/model-analysis-tools/pull/22))

Theme creation (`themes create`), suite library (`library`, `library show` / `suites show`), and multi-model hosted runs (`execute --hosted --models …`) call `analysis.botz.ai` with your session. Default runner is **Grok 4.7 (high)**.

Until PR #22 (and the follow-up **POST /api/themes** theme-pack API) land on the hosted site, `themes create` and some library fields may return 404 from production — use a staging site via `--site` or run against a workspace checkout that includes that branch.

## Development

Node **22.13+**. Runtime code is ESM JavaScript (`.mjs`); `pnpm lint` runs `tsc --noEmit` for type checking. `pnpm build` also runs `tsdown` (stub entry; full TypeScript CLI port is future work).

```bash
pnpm install
pnpm test
```

## License

MIT