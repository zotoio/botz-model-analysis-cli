import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

/** Create an isolated temp workspace with prompt-suite run layout. */
export function createTempWorkspace(prefix = "mat-hooks-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const runRel = "prompt-suites/output/out-test-suite-20260812-120000";
  const runDir = join(root, runRel);
  mkdirSync(join(runDir, "C01-P01"), { recursive: true });
  mkdirSync(join(root, "hooks/state"), { recursive: true });
  writeFileSync(join(root, "prompt-suites/output/.active-run"), `${runRel}\n`, "utf8");
  writeFileSync(
    join(root, "hooks/state/prompt-ids.json"),
    JSON.stringify(
      {
        by_subagent_id: {},
        by_conversation_id: {},
        subagent_conversations: {},
        parent_conversation_ids: {},
        pending_prompt_ids: [],
        dispatch_by_prompt_hash: {},
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  return { root, runDir, runRel, workspaceRoots: [root] };
}

export function writeQuestionCapture(runDir, promptId, records) {
  const dir = join(runDir, promptId);
  mkdirSync(dir, { recursive: true });
  const eventsPath = join(dir, "events.jsonl");
  writeFileSync(
    eventsPath,
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    "utf8",
  );
  return { dir, eventsPath };
}

export function cleanupWorkspace(root) {
  rmSync(root, { recursive: true, force: true });
}

export function record(hook, payload, extra = {}) {
  return {
    hook,
    captured_at: extra.captured_at ?? "2026-08-12T08:00:00.000Z",
    conversation_id: extra.conversation_id ?? null,
    subagent_id: extra.subagent_id ?? null,
    payload,
  };
}
