# ADT Quant RSI mock fixture

`mock-bundle-v1.json` is an `adt-quant-eval-bundle/1` file: five model slots (`jev-1.14.0`, `mammoth-1`, `elephant-1`, `Grok 4.7`, `Claude Opus 5.5`), eight `eval-epoch-report/1` epochs each, exactly as printed by `python -m core.evals.harness --seed N` in zotoio/adt-quant-rsi (commit recorded in the file's `source.commit`).

- Every epoch was produced by `mock-decision-v1` on seeded fixtures: no paid calls, no network, no accounts. A slot name labels a mock stand-in series; slot k uses seeds 100k+1 to 100k+8. The numbers are not model performance.
- Regenerate (deterministic; byte-identical for the same adt-quant-rsi commit):

```bash
cd <adt-quant-rsi checkout> && uv sync --frozen
python3 scripts/adt-quant-make-mock-bundle.py --adt-root <adt-quant-rsi checkout> \
  --out tests/fixtures/adt-quant/mock-bundle-v1.json
node scripts/adt-quant-report.mjs --bundle tests/fixtures/adt-quant/mock-bundle-v1.json \
  --out-dir prompt-suites/reports/adt-quant-mock-sample
```

- `prompt-suites/reports/adt-quant-mock-sample/` is the committed sample report; a test fails if it drifts from the generator.
- Epoch hashes are as the harness wrote them. This report does not re-verify them; the harness ledger does (`read_eval_epoch`).
