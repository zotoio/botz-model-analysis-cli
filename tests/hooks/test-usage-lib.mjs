import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  billedFromGetUsage,
  costFromRecords,
  durationMsFromPayloads,
  normalizeCost,
  normalizeTokenUsage,
  sumCost,
  sumUsage,
  usageFromRecords,
} from "../../hooks/usage-lib.mjs";

describe("usage-lib", () => {
  it("normalizes camelCase SDK usage and numeric cost", () => {
    assert.deepEqual(
      normalizeTokenUsage({ inputTokens: 8, outputTokens: 2, cacheReadTokens: 1 }),
      {
        input_tokens: 8,
        output_tokens: 2,
        cache_read_tokens: 1,
        cache_write_tokens: null,
        reasoning_tokens: null,
        total_tokens: 10,
      },
    );
    assert.deepEqual(normalizeCost(3.5), { charged_cents: 3.5, raw_cost_cents: null });
    assert.deepEqual(normalizeCost({ chargedCents: 7, rawCostCents: 9 }), {
      charged_cents: 7,
      raw_cost_cents: 9,
    });
  });

  it("prefers a matching getUsage run and last stop/usage records", () => {
    const billed = billedFromGetUsage(
      {
        usage: { totalTokens: 1 },
        cost: { chargedCents: 1 },
        runs: [
          { runId: "run-a", usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 }, cost: { chargedCents: 2 } },
        ],
      },
      "run-a",
    );
    assert.equal(billed.usage.total_tokens, 10);
    assert.equal(billed.cost.charged_cents, 2);

    const records = [
      { hook: "usage", payload: { usage: { totalTokens: 3 }, cost: { chargedCents: 1 } } },
      { hook: "subagentStop", payload: { duration_ms: 42, usage: { totalTokens: 9 }, cost: { chargedCents: 4 } } },
    ];
    assert.equal(usageFromRecords(records).total_tokens, 9);
    assert.equal(costFromRecords(records).charged_cents, 4);
    assert.equal(durationMsFromPayloads(records), 42);
  });

  it("sums token and cost fields across attempts", () => {
    const usage = sumUsage([
      { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
      { input_tokens: 4, output_tokens: null, total_tokens: 4 },
    ]);
    assert.equal(usage.input_tokens, 5);
    assert.equal(usage.output_tokens, 2);
    assert.equal(usage.total_tokens, 7);
    assert.deepEqual(sumCost([{ charged_cents: 1.5 }, { charged_cents: 2, raw_cost_cents: 3 }]), {
      charged_cents: 3.5,
      raw_cost_cents: 3,
    });
  });
});
