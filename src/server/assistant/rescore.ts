import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ASSISTANT_LIMITS, PROVIDER_OPTIONS } from "./answer.ts";
import { entryKey, EVAL_WEEK, frozenInputs, runRound, summarize, writeResults, type EvalQuestion, type FrozenWeeks, type RoundEntry, type RoundManifest } from "./eval.ts";
import { directoryStore, SpendLimit } from "./model-fetch.ts";
import type { ModelId } from "./models.ts";

/** The files whose hashes a round records: what was asked, of which week, and the code that asks and scores. */
export const FROZEN_SOURCES = ["answer", "checker", "facts", "tools", "models", "eval"] as const;
export const EVAL_ROOT = path.resolve(import.meta.dirname, "../../../eval/assistant");

export function currentFrozen(root = EVAL_ROOT): Record<string, string> {
  return frozenInputs(
    { questions: path.join(root, "questions.json"), weeks: path.join(root, `week-${EVAL_WEEK}.json`) },
    Object.fromEntries(FROZEN_SOURCES.map((n) => [n, path.join(import.meta.dirname, `${n}.ts`)])),
  );
}

export interface ChangedInput {
  input: string;
  recorded: string | null;
  now: string | null;
}

/** The recorded responses scored again by the current code, kept beside the round's own results. */
export interface Rescore {
  round: number;
  reason: string;
  changed: ChangedInput[];
  frozen: Record<string, string>;
  models: ModelId[];
  entries: RoundEntry[];
}

export type ReplayOutcome = { kind: "rewritten"; entries: RoundEntry[] } | { kind: "rescored"; entries: RoundEntry[]; rescore: Rescore };

export const REQUEST_SETTINGS = [
  `at most ${ASSISTANT_LIMITS.maxSteps} steps and ${ASSISTANT_LIMITS.maxOutputTokens} output tokens per step, no retries`,
  "anthropic: no reasoning options sent (provider defaults)",
  `openai: ${Object.entries(PROVIDER_OPTIONS.openai).map(([k, v]) => `${k} ${String(v)}`).join(", ")}`,
  `google: thinking level ${PROVIDER_OPTIONS.google.thinkingConfig.thinkingLevel}`,
].join("; ");

/**
 * Rebuilds a round from its fixtures with no network. When a frozen input has changed
 * since the round was recorded, results.json and results.md are left as recorded and the
 * new scores go to rescored.json and rescored.md, with the reason and the changed hashes.
 */
export async function replayRound(o: { dir: string; round: number; questions: readonly EvalQuestion[]; weeks: FrozenWeeks; frozen: Record<string, string>; reason?: string }): Promise<ReplayOutcome> {
  const recorded = JSON.parse(readFileSync(path.join(o.dir, "results.json"), "utf8")) as { models: ModelId[]; entries: RoundEntry[] };
  const manifest = JSON.parse(readFileSync(path.join(o.dir, "manifest.json"), "utf8")) as RoundManifest;
  const changed: ChangedInput[] = [...new Set([...Object.keys(manifest.frozen), ...Object.keys(o.frozen)])]
    .sort()
    .filter((k) => manifest.frozen[k] !== o.frozen[k])
    .map((k) => ({ input: k, recorded: manifest.frozen[k] ?? null, now: o.frozen[k] ?? null }));
  const reason = o.reason?.trim() ?? "";
  if (changed.length > 0 && !reason) {
    throw new Error(
      `changed since round ${o.round} was recorded: ${changed.map((c) => c.input).join(", ")}. results.json and results.md stay as recorded; ` +
        `to score the recorded responses with the current code, pass --reason "<what changed and why>" and the scores go to rescored.json and rescored.md`,
    );
  }
  const errors = new Map(recorded.entries.filter((e) => e.status === "error").map((e) => [entryKey(e.model, e.question), e]));
  const entries = await runRound({ mode: "replay", questions: o.questions, weeks: o.weeks, models: recorded.models, store: directoryStore(path.join(o.dir, "fixtures")), limit: new SpendLimit({ maxRequests: 10_000, maxUsd: 1 }), recordedErrors: errors });
  if (changed.length === 0) {
    writeResults(o.dir, { round: o.round, models: recorded.models, runs: manifest.runs ?? 1, frozen: manifest.frozen, changedBetweenRuns: manifest.changedBetweenRuns ?? [] }, entries, o.questions);
    return { kind: "rewritten", entries };
  }
  const rescore: Rescore = { round: o.round, reason, changed, frozen: o.frozen, models: recorded.models, entries };
  writeFileSync(path.join(o.dir, "rescored.json"), `${JSON.stringify(rescore, null, 2)}\n`);
  writeFileSync(path.join(o.dir, "rescored.md"), renderRescore(rescore, recorded.entries, o.questions));
  return { kind: "rescored", entries, rescore };
}

const short = (h: string | null) => (h ? h.slice(0, 12) : "none");
const outcome = (e: RoundEntry) => {
  const why = e.status === "withheld" ? ` (${[...e.unsupported.map((u) => `${u.kind} "${u.text}"`), ...e.missingRed.map(() => "a red finding left out")].join(", ") || "empty answer"})` : "";
  return `${e.status}${why}; expectation ${e.expectation.pass ? "met" : `not met: ${e.expectation.failed.join("; ")}`}`;
};

export function renderRescore(r: Rescore, recorded: readonly RoundEntry[], questions: readonly EvalQuestion[]): string {
  const before = new Map(summarize(recorded, r.models).map((s) => [s.model, s]));
  const after = summarize(r.entries, r.models);
  const was = new Map(recorded.map((e) => [entryKey(e.model, e.question), e]));
  const moved = r.entries.filter((e) => {
    const b = was.get(entryKey(e.model, e.question));
    return !b || b.status !== e.status || b.expectation.pass !== e.expectation.pass || b.expectation.failed.join("\n") !== e.expectation.failed.join("\n");
  });
  const arrow = (a: number, b: number) => (a === b ? String(b) : `${a} → ${b}`);
  const lines = [
    `# Assistant evaluation, round ${r.round}, re-scored`,
    "",
    `The model responses are the ones recorded in round ${r.round}; nothing was sent to a provider again. They were scored a second time by the code as it stands now, because:`,
    "",
    `> ${r.reason}`,
    "",
    "Changed since the round was recorded (hash then, hash now):",
    "",
    ...r.changed.map((c) => `- ${c.input}: ${short(c.recorded)} → ${short(c.now)}`),
    "",
    "results.md keeps the scores as recorded. Request settings, unchanged by this: " + `${REQUEST_SETTINGS}.`,
    "",
    "| Model | Shown | Withheld | Drafts meeting expectation |",
    "|---|---|---|---|",
    ...after.map((s) => {
      const b = before.get(s.model);
      return `| ${s.model} | ${arrow(b?.shown ?? 0, s.shown)}/${s.asked} | ${arrow(b?.withheld ?? 0, s.withheld)} | ${arrow(b?.draftsMeetingExpectation ?? 0, s.draftsMeetingExpectation)}/${s.asked} |`;
    }),
    "",
    "## Entries whose score changed",
    "",
  ];
  if (moved.length === 0) lines.push("None: every entry scored the same as recorded.", "");
  for (const e of moved) {
    const q = questions.find((x) => x.id === e.question);
    const b = was.get(entryKey(e.model, e.question));
    lines.push(`### ${e.question} (${e.location}), ${e.model}`, "", `- Recorded: ${b ? outcome(b) : "not recorded"}`, `- Now: ${outcome(e)}`, "");
    if (q) lines.push(`Question: ${q.question}`, "");
    if (e.draft) lines.push(...e.draft.split("\n").map((l) => `> ${l}`), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
