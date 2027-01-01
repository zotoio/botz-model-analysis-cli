# ADT Quant RSI: decision-model and eval results

> **MOCK RESULTS. Each model name labels a series that stands in for that model; every number was produced by the harness's mock decision model on seeded fixtures, with zero paid calls and zero accounts. These are not model performance numbers.**

Models in this report (name with version, implementation that produced the numbers):

| Model | Implementation | Epochs | asof | Seeds |
|---|---|---:|---|---|
| jev-1.14.0 | mock-decision-v1 (mock) | 8 | 2026-06-01 | 1, 2, 3, 4, 5, 6, 7, 8 |
| mammoth-1 | mock-decision-v1 (mock) | 8 | 2026-06-01 | 101, 102, 103, 104, 105, 106, 107, 108 |
| elephant-1 | mock-decision-v1 (mock) | 8 | 2026-06-01 | 201, 202, 203, 204, 205, 206, 207, 208 |
| Grok 4.7 | mock-decision-v1 (mock) | 8 | 2026-06-01 | 301, 302, 303, 304, 305, 306, 307, 308 |
| Claude Opus 5.5 | mock-decision-v1 (mock) | 8 | 2026-06-01 | 401, 402, 403, 404, 405, 406, 407, 408 |

## Method

- Tukey fences: Q1 - 1.5 x IQR and Q3 + 1.5 x IQR (the standard 1.5 IQR fences; no tuned threshold).
- Quartiles: linear interpolation between order statistics (R type 7).
- Box and median use every value. Whiskers end at the most extreme value inside the fences. Values outside the fences are trimmed from the drawn range and counted next to each box.
- One sample is one eval-epoch value (or one walk-forward fold in one epoch for regime macro-F1). The Tukey statistics describe the spread of samples across epochs, not across items inside an epoch.
- Every table row spells out what its denominator counts and how many were abstained or skipped. Abstains are never scored as correct.
- Rates are shown as percentages of their stated denominator; the eval harness stores them in parts per million (ppm) and the report divides by 1,000,000.
- Boxplots are in `index.html` next to this file.

## Signal direction

### Accuracy (up/flat/down)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 32.0% | 30.5% to 34.6% | 28.9% to 36.0% | 1 of 8 trimmed (42.1%) | 303 of 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| mammoth-1 | 29.8% | 28.9% to 30.9% | 26.3% to 31.6% | 1 of 8 trimmed (41.2%) | 282 of 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| elephant-1 | 32.9% | 28.7% to 35.1% | 26.3% to 37.7% | 1 of 8 trimmed (44.7%) | 303 of 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| Grok 4.7 | 33.3% | 30.5% to 35.3% | 28.1% to 36.8% | 0 trimmed | 300 of 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| Claude Opus 5.5 | 36.4% | 33.1% to 38.2% | 30.7% to 42.1% | 0 trimmed | 329 of 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |

### Balanced accuracy

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 32.0% | 30.5% to 34.6% | 28.9% to 36.0% | 1 of 8 trimmed (42.1%) | 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| mammoth-1 | 29.8% | 28.9% to 30.9% | 26.3% to 31.6% | 1 of 8 trimmed (41.2%) | 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| elephant-1 | 32.9% | 28.7% to 35.1% | 26.3% to 37.7% | 1 of 8 trimmed (44.7%) | 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| Grok 4.7 | 33.3% | 30.5% to 35.3% | 28.1% to 36.8% | 0 trimmed | 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |
| Claude Opus 5.5 | 36.4% | 33.1% to 38.2% | 30.7% to 42.1% | 0 trimmed | 912 scored items; pooled over 8 samples (114 per sample); 0 abstained |

## Calibration

### Brier score, raw (lower is better)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.393 | 0.375 to 0.410 | 0.372 to 0.423 | 2 of 8 trimmed (0.239, 0.486) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| mammoth-1 | 0.279 | 0.255 to 0.396 | 0.161 to 0.432 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| elephant-1 | 0.317 | 0.260 to 0.386 | 0.204 to 0.481 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Grok 4.7 | 0.285 | 0.267 to 0.296 | 0.232 to 0.315 | 1 of 8 trimmed (0.217) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Claude Opus 5.5 | 0.307 | 0.282 to 0.360 | 0.222 to 0.405 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |

### Brier score, Platt (lower is better)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.256 | 0.250 to 0.281 | 0.231 to 0.263 | 2 of 8 trimmed (0.332, 0.441) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| mammoth-1 | 0.264 | 0.244 to 0.298 | 0.217 to 0.329 | 1 of 8 trimmed (0.493) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| elephant-1 | 0.257 | 0.249 to 0.278 | 0.222 to 0.261 | 2 of 8 trimmed (0.330, 0.350) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Grok 4.7 | 0.247 | 0.243 to 0.255 | 0.237 to 0.266 | 1 of 8 trimmed (0.344) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Claude Opus 5.5 | 0.259 | 0.255 to 0.263 | 0.248 to 0.272 | 1 of 8 trimmed (0.232) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |

### Brier score, isotonic (lower is better)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.297 | 0.249 to 0.407 | 0.239 to 0.563 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| mammoth-1 | 0.266 | 0.228 to 0.427 | 0.219 to 0.529 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| elephant-1 | 0.265 | 0.242 to 0.275 | 0.206 to 0.281 | 1 of 8 trimmed (0.510) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Grok 4.7 | 0.252 | 0.235 to 0.271 | 0.221 to 0.278 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Claude Opus 5.5 | 0.253 | 0.247 to 0.268 | 0.231 to 0.274 | 1 of 8 trimmed (0.305) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |

### ECE, raw (10 equal-mass bins, lower is better)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.464 | 0.403 to 0.505 | 0.367 to 0.564 | 1 of 8 trimmed (0.229) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| mammoth-1 | 0.339 | 0.295 to 0.372 | 0.251 to 0.394 | 2 of 8 trimmed (0.150, 0.501) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| elephant-1 | 0.401 | 0.281 to 0.499 | 0.221 to 0.536 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Grok 4.7 | 0.322 | 0.296 to 0.348 | 0.269 to 0.423 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Claude Opus 5.5 | 0.388 | 0.303 to 0.411 | 0.227 to 0.481 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |

### Log-loss, raw, nats (lower is better)

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 1.149 | 1.096 to 1.222 | 1.073 to 1.267 | 2 of 8 trimmed (0.660, 1.460) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| mammoth-1 | 0.855 | 0.703 to 1.094 | 0.480 to 1.340 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| elephant-1 | 0.878 | 0.811 to 1.046 | 0.602 to 1.354 | 1 of 8 trimmed (1.700) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Grok 4.7 | 0.842 | 0.722 to 0.886 | 0.635 to 0.892 | 1 of 8 trimmed (1.243) | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |
| Claude Opus 5.5 | 0.909 | 0.813 to 1.055 | 0.641 to 1.223 | 0 trimmed | 128 held-out test items; pooled over 8 samples (16 per sample); 0 abstained |

## Chart box / image

### Box hit rate

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.0% | 0.0% to 0.0% | 0.0% to 0.0% | 0 trimmed | 0 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| mammoth-1 | 0.0% | 0.0% to 0.0% | 0.0% to 0.0% | 0 trimmed | 0 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| elephant-1 | 0.0% | 0.0% to 0.0% | 0.0% to 0.0% | 0 trimmed | 0 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Grok 4.7 | 0.0% | 0.0% to 0.0% | 0.0% to 0.0% | 0 trimmed | 0 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Claude Opus 5.5 | 0.0% | 0.0% to 0.0% | 0.0% to 0.0% | 0 trimmed | 0 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |

### Mean IoU

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.006 | 0.000 to 0.010 | 0.000 to 0.015 | 1 of 8 trimmed (0.031) | 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| mammoth-1 | 0.008 | 0.001 to 0.021 | 0.000 to 0.034 | 0 trimmed | 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| elephant-1 | 0.003 | 0.000 to 0.008 | 0.000 to 0.011 | 1 of 8 trimmed (0.033) | 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Grok 4.7 | 0.006 | 0.005 to 0.011 | 0.000 to 0.016 | 1 of 8 trimmed (0.025) | 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Claude Opus 5.5 | 0.010 | 0.000 to 0.017 | 0.000 to 0.018 | 1 of 8 trimmed (0.046) | 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |

### Image pattern accuracy

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.0% | 0.0% to 33.3% | 0.0% to 66.7% | 0 trimmed | 4 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| mammoth-1 | 33.3% | 33.3% to 33.3% | 33.3% to 33.3% | 1 of 8 trimmed (100.0%) | 10 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| elephant-1 | 33.3% | 0.0% to 33.3% | 0.0% to 33.3% | 0 trimmed | 5 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Grok 4.7 | 33.3% | 25.0% to 33.3% | 33.3% to 33.3% | 3 of 8 trimmed (0.0%, 0.0%, 66.7%) | 7 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |
| Claude Opus 5.5 | 50.0% | 0.0% to 66.7% | 0.0% to 66.7% | 0 trimmed | 9 of 24 chart renders; pooled over 8 samples (3 per sample); 0 abstained |

## Regime

### Macro-F1 per walk-forward fold

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 31.3% | 20.6% to 41.5% | 6.7% to 50.0% | 0 trimmed | 240 classified sessions; pooled over 16 samples (15 per sample); 0 abstained |
| mammoth-1 | 25.2% | 20.0% to 36.4% | 6.7% to 56.3% | 0 trimmed | 240 classified sessions; pooled over 16 samples (15 per sample); 0 abstained |
| elephant-1 | 30.7% | 27.7% to 42.6% | 17.6% to 63.3% | 0 trimmed | 240 classified sessions; pooled over 16 samples (15 per sample); 0 abstained |
| Grok 4.7 | 29.2% | 26.3% to 36.4% | 18.8% to 49.4% | 1 of 16 trimmed (64.6%) | 240 classified sessions; pooled over 16 samples (15 per sample); 0 abstained |
| Claude Opus 5.5 | 34.7% | 26.3% to 45.5% | 0.0% to 53.5% | 0 trimmed | 240 classified sessions; pooled over 16 samples (15 per sample); 0 abstained |

## News impact

### Spearman rank correlation with abnormal return

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 0.000 | -0.600 to 0.325 | -0.900 to 0.900 | 0 trimmed | 40 replayed news items; pooled over 8 samples (5 per sample); 0 abstained |
| mammoth-1 | -0.100 | -0.350 to 0.200 | -0.600 to 0.600 | 0 trimmed | 40 replayed news items; pooled over 8 samples (5 per sample); 0 abstained |
| elephant-1 | 0.000 | -0.200 to 0.300 | -0.700 to 0.900 | 0 trimmed | 40 replayed news items; pooled over 8 samples (5 per sample); 0 abstained |
| Grok 4.7 | -0.050 | -0.150 to 0.125 | -0.300 to 0.200 | 2 of 8 trimmed (-1.000, 0.800) | 40 replayed news items; pooled over 8 samples (5 per sample); 0 abstained |
| Claude Opus 5.5 | -0.400 | -0.600 to -0.225 | -0.800 to 0.000 | 1 of 8 trimmed (0.600) | 40 replayed news items; pooled over 8 samples (5 per sample); 0 abstained |

## Risk veto

### Veto precision

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 33.3% | 25.0% to 54.2% | 25.0% to 66.7% | 1 of 8 trimmed (100.0%) | 10 of 25 vetoes issued; pooled over 8 samples; 0 abstained |
| mammoth-1 | 50.0% | 33.3% to 50.0% | 33.3% to 50.0% | 2 of 8 trimmed (0.0%, 100.0%) | 8 of 19 vetoes issued; pooled over 8 samples; 0 abstained |
| elephant-1 | 66.7% | 41.7% to 100.0% | 0.0% to 100.0% | 0 trimmed | 9 of 15 vetoes issued; pooled over 7 samples; 0 abstained |
| Grok 4.7 | 50.0% | 18.8% to 54.2% | 0.0% to 66.7% | 0 trimmed | 11 of 25 vetoes issued; pooled over 8 samples; 0 abstained |
| Claude Opus 5.5 | 12.5% | 0.0% to 27.1% | 0.0% to 33.3% | 1 of 8 trimmed (100.0%) | 4 of 19 vetoes issued; pooled over 8 samples; 0 abstained |

### Veto recall

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 50.0% | 50.0% to 62.5% | 50.0% to 50.0% | 2 of 8 trimmed (100.0%, 100.0%) | 10 of 16 drawdown and gap events; pooled over 8 samples (2 per sample); 0 abstained |
| mammoth-1 | 50.0% | 50.0% to 50.0% | 50.0% to 50.0% | 2 of 8 trimmed (0.0%, 100.0%) | 8 of 16 drawdown and gap events; pooled over 8 samples (2 per sample); 0 abstained |
| elephant-1 | 50.0% | 37.5% to 100.0% | 0.0% to 100.0% | 0 trimmed | 9 of 16 drawdown and gap events; pooled over 8 samples (2 per sample); 0 abstained |
| Grok 4.7 | 100.0% | 37.5% to 100.0% | 0.0% to 100.0% | 0 trimmed | 11 of 16 drawdown and gap events; pooled over 8 samples (2 per sample); 0 abstained |
| Claude Opus 5.5 | 25.0% | 0.0% to 50.0% | 0.0% to 50.0% | 0 trimmed | 4 of 16 drawdown and gap events; pooled over 8 samples (2 per sample); 0 abstained |

## Paired PnL (exploratory)

### Mean paired net PnL, basis points per day

| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |
|---|---:|---:|---:|---|---|
| jev-1.14.0 | 40.97 | 38.32 to 48.08 | 32.64 to 51.68 | 0 trimmed | 320 paired trading days; pooled over 8 samples (40 per sample); 0 abstained |
| mammoth-1 | 41.39 | 38.78 to 44.93 | 37.47 to 46.64 | 1 of 8 trimmed (28.32) | 320 paired trading days; pooled over 8 samples (40 per sample); 0 abstained |
| elephant-1 | 35.74 | 30.76 to 37.45 | 28.43 to 38.94 | 0 trimmed | 320 paired trading days; pooled over 8 samples (40 per sample); 0 abstained |
| Grok 4.7 | 38.53 | 34.92 to 42.69 | 25.45 to 47.04 | 0 trimmed | 320 paired trading days; pooled over 8 samples (40 per sample); 0 abstained |
| Claude Opus 5.5 | 42.27 | 39.37 to 43.87 | 34.50 to 50.26 | 0 trimmed | 320 paired trading days; pooled over 8 samples (40 per sample); 0 abstained |

## Source

- zotoio/adt-quant-rsi at 360961d71c084a790a69857d9e43c495ec043c6e: uv run python -m core.evals.harness --seed N  (seeds 100k+1..100k+8 for slot k=0..4)
