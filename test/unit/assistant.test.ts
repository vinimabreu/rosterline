import { test } from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import { ASSISTANT_LIMITS, askAssistant, factualSummary, instructionsFor, withheldReason } from "../../src/server/assistant/answer.ts";
import { checkAnswer } from "../../src/server/assistant/checker.ts";
import { weekFacts, type FactsInput, type WeekFacts } from "../../src/server/assistant/facts.ts";
import { catalogEntry, MODEL_CATALOG, modelRegistry, resolveModel, UnknownModelError, type ModelId } from "../../src/server/assistant/models.ts";
import { canonicalJson, FixtureMissingError, fixtureKey, memoryStore, modelFetch, SpendLimit, SpendLimitError, usageOf } from "../../src/server/assistant/model-fetch.ts";
import { daySchedule, findPerson, personShifts, weekOverview } from "../../src/server/assistant/tools.ts";
import type { ShiftView } from "../../src/server/app/schedule.ts";
import { evaluateWeek } from "../../src/server/rules/engine.ts";
import type { Finding, Policy } from "../../src/server/rules/types.ts";
import { zonedTimeToInstant } from "../../src/server/rules/time.ts";
import { fakeProvider } from "../support/fake-providers.ts";

// The fake Gemini responses carry no thought signature; the SDK says so on every call.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

const TZ = "America/New_York";
const WEEK = "2026-12-21";
const ID = { avery: "0b6a5c3e-1f2d-4c5b-9a8e-7d6c5b4a3f21", blake: "1c7b6d4f-2e3a-4d6c-8b9f-8e7d6c5b4a32", cody: "2d8c7e5a-3f4b-4e7d-9cab-9f8e7d6c5b43" };

function shift(id: string, personId: string, personName: string, date: string, start: string, hours: number, station: ShiftView["station"] = "line"): ShiftView {
  const s = zonedTimeToInstant(date, start, TZ);
  return { id, personId, personName, locationId: "loc", station, start: new Date(s).toISOString(), end: new Date(s + hours * 3_600_000).toISOString() };
}

function input(): FactsInput {
  const shifts = [
    shift("s1", ID.avery, "Avery Chen", "2026-12-21", "15:00", 8),
    shift("s2", ID.avery, "Avery Chen", "2026-12-22", "07:00", 8),
    shift("s3", ID.blake, "Blake Morgan", "2026-12-21", "16:00", 7, "server"),
    shift("s4", ID.blake, "Blake Morgan", "2026-12-27", "22:00", 5, "dish"),
  ];
  const findings: Finding[] = [
    { ruleId: "clopening", severity: "red", shiftIds: ["s1", "s2"], personId: ID.avery, date: "2026-12-22", measured: 480, limit: 600, unit: "minutes", message: "Rest of 8 h before the shift starting 2026-12-22 07:00; the minimum is 10 h." },
    { ruleId: "coverage", severity: "red", shiftIds: [], date: "2026-12-23", station: "line", daypart: "dinner", measured: 0, limit: 1, unit: "staff", message: "dinner on 2026-12-23: line has 0 of 1 needed." },
  ];
  return {
    location: { name: "Pier 9" },
    weekStart: WEEK,
    timeZone: TZ,
    shifts,
    findings,
    coverage: [{ station: "line", daypart: "dinner", minStaff: 1, weekdays: [1, 3] }],
    people: [
      { id: ID.avery, name: "Avery Chen" },
      { id: ID.blake, name: "Blake Morgan" },
      { id: ID.cody, name: "Cody Avery" },
    ],
    publication: null,
  };
}

const FACTS: WeekFacts = weekFacts(input());
const KNOWN = ["Avery Chen", "Blake Morgan", "Cody Avery", "Dana Lee"];

// ---------- facts and tools ----------

test("week facts carry names, local dates and times in a fixed order, and no database ids", () => {
  const shuffled = input();
  shuffled.shifts.reverse();
  shuffled.findings.reverse();
  shuffled.people.reverse();
  assert.equal(canonicalJson(weekFacts(shuffled)), canonicalJson(FACTS), "input order does not change the facts");
  const everything = JSON.stringify([FACTS, weekOverview(FACTS), personShifts(FACTS, "Avery"), daySchedule(FACTS, "2026-12-21")]);
  assert.doesNotMatch(everything, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  assert.doesNotMatch(everything, /\bs[1-4]\b/, "shift ids stay out too");
  assert.deepEqual(FACTS.totals, { red: 2, yellow: 0, invalid: 0, shifts: 4, people: 2 });
  assert.deepEqual(FACTS.toPublish, ["write_override_reason_for_red"]);
  assert.deepEqual(FACTS.findings.map((f) => [f.rule, f.person, f.measured, f.limit]), [
    ["clopening", "Avery Chen", "8 h", "10 h"],
    ["coverage", null, "0 people", "1 person"],
  ]);
  assert.deepEqual(FACTS.people.find((p) => p.name === "Blake Morgan")?.shifts.at(-1), { date: "2026-12-27", day: "Sun Dec 27", start: "22:00", end: "03:00", endsNextDay: true, station: "dish", hours: "5 h" });
});

test("each day says covered, short or no minimum set, by the rule engine's own findings", () => {
  const night = (id: string, date: string, start: string, hours: number, station: ShiftView["station"]) => shift(id, ID.blake, "Blake Morgan", date, start, hours, station);
  const shifts = [
    night("m1", "2026-12-21", "15:00", 8, "line"),
    // On the floor for part of Tuesday's dinner only, which is short, not covered.
    night("m2", "2026-12-22", "17:00", 3, "line"),
    night("m3", "2026-12-26", "15:00", 8, "server"),
  ];
  // Two minimums for the line on Monday, a weekend-only one, and one set to 0. Saturday
  // has a server at dinner, no host, and nobody at lunch: covered beside short, both ways.
  const coverage: FactsInput["coverage"] = [
    { station: "line", daypart: "dinner", minStaff: 1, weekdays: [1, 2] },
    { station: "line", daypart: "dinner", minStaff: 2, weekdays: [1] },
    { station: "server", daypart: "dinner", minStaff: 1, weekdays: [6, 7] },
    { station: "server", daypart: "lunch", minStaff: 1, weekdays: [6] },
    { station: "host", daypart: "dinner", minStaff: 1, weekdays: [6] },
    { station: "dish", daypart: "dinner", minStaff: 0, weekdays: null },
  ];
  const policy: Policy = {
    timeZone: TZ, minRestMinutes: 600, weeklyYellowMinutes: 2400, weeklyRedMinutes: 3000,
    dayparts: { lunch: { start: "11:00", end: "15:00" }, dinner: { start: "17:00", end: "22:00" } },
    coverage: coverage.map(({ weekdays, ...c }) => ({ ...c, locationId: "loc", ...(weekdays ? { weekdays } : {}) })),
  };
  const engineShifts = shifts.map((s) => ({ id: s.id, personId: s.personId, locationId: s.locationId, station: s.station, start: Date.parse(s.start), end: Date.parse(s.end) }));
  const findings = evaluateWeek({ weekStart: WEEK, policy, shifts: engineShifts });
  const facts = weekFacts({ ...input(), shifts, coverage, findings });

  assert.deepEqual(facts.coverage?.map((c) => `${c.day}: ${c.daypart} ${c.station} ${c.status}, needs ${c.needs}`), [
    "Mon Dec 21: dinner line short, needs 2",
    "Tue Dec 22: dinner line short, needs 1",
    "Sat Dec 26: lunch server short, needs 1",
    "Sat Dec 26: dinner server covered, needs 1",
    "Sat Dec 26: dinner host short, needs 1",
    "Sun Dec 27: dinner server short, needs 1",
  ]);
  const key = (c: { date: string; daypart?: string | undefined; station?: string | undefined }) => `${c.date} ${c.daypart} ${c.station}`;
  assert.deepEqual(new Set(facts.coverage?.filter((c) => c.status === "short").map(key)), new Set(findings.filter((f) => f.ruleId === "coverage").map(key)), "short exactly where the engine found a gap");

  const everyStation = ["line", "server", "host", "dish"];
  assert.deepEqual(weekOverview(facts).coverage, {
    minimums: facts.coverage,
    noMinimum: [
      { daypart: "lunch", stations: ["line", "host", "dish"] },
      { daypart: "lunch", stations: ["server"], dates: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-27"] },
      { daypart: "dinner", stations: ["dish"] },
      { daypart: "dinner", stations: ["line"], dates: ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"] },
      { daypart: "dinner", stations: ["server"], dates: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"] },
      { daypart: "dinner", stations: ["host"], dates: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-27"] },
    ],
  });
  const wednesday = daySchedule(facts, "2026-12-23");
  assert.deepEqual(wednesday.found && wednesday.coverage, { minimums: [], noMinimum: [{ daypart: "lunch", stations: everyStation }, { daypart: "dinner", stations: everyStation }] });
  const saturday = daySchedule(facts, "2026-12-26");
  assert.deepEqual(saturday.found && saturday.coverage?.minimums.map((c) => [c.daypart, c.station, c.status]), [["lunch", "server", "short"], ["dinner", "server", "covered"], ["dinner", "host", "short"]]);

  // The week of rounds 1 and 2 has no rows, and the tools answer it as they did when it was recorded.
  const { coverage: _, ...before } = facts;
  const day = daySchedule(before, "2026-12-21");
  assert.deepEqual(["coverage" in weekOverview(before), "coverage" in day], [false, false]);
});

test("a station that is short is asked for once, by its finding, and the rows give the checker no new times", () => {
  const c = checkAnswer("Yes, the line is covered on Monday.", overview, KNOWN);
  assert.equal(c.missingRed.length, FACTS.findings.filter((f) => f.severity === "red").length);
  assert.doesNotMatch(JSON.stringify(weekOverview(FACTS).coverage), /\d{2}:\d{2}/);
});

test("a person is found by full name, or by a first or last name only one person has", () => {
  assert.equal(findPerson(FACTS.people, "avery chen")?.name, "Avery Chen");
  assert.equal(findPerson(FACTS.people, "Morgan")?.name, "Blake Morgan");
  assert.equal(findPerson(FACTS.people, "Zoe"), null);
  assert.equal(findPerson(FACTS.people, ""), null);
  const twoAverys = [...FACTS.people, { name: "Avery Stone", hours: "0 h", shifts: [] }];
  assert.equal(findPerson(twoAverys, "Avery"), null, "ambiguous first name");
  const missing = personShifts(FACTS, "Zoe");
  assert.deepEqual([missing.found, "people" in missing && missing.people], [false, ["Avery Chen", "Blake Morgan"]]);
  const day = daySchedule(FACTS, "2026-12-30");
  assert.equal(day.found, false);
  const monday = daySchedule(FACTS, "2026-12-21");
  assert.deepEqual(monday.found && monday.shifts.map((s) => `${s.start} ${s.name}`), ["15:00 Avery Chen", "16:00 Blake Morgan"]);
});

// ---------- checker ----------

const overview = [weekOverview(FACTS)];
const avery = [personShifts(FACTS, "Avery Chen")];

test("a lookup that finds nothing does not repeat what the model asked for", () => {
  // Tool results are the checker's evidence, so an echoed name, number or date would pass as found.
  const asked = ["Robin Vale", "Avery Chen 555-0142", "2026-12-30"] as const;
  const misses = [personShifts(FACTS, asked[0]), personShifts(FACTS, asked[1]), daySchedule(FACTS, asked[2])];
  assert.deepEqual(misses.map((m) => m.found), [false, false, false]);
  const text = JSON.stringify(misses);
  for (const piece of [...asked, "Robin", "Vale", "555", "0142", "12-30"]) assert.ok(!text.includes(piece), piece);
  const drafts = [
    "Robin Vale can cover Avery Chen's Tuesday open from 07:00 to 15:00.",
    "Avery Chen's phone number is 555-0142.",
    "Avery Chen also has a shift on Dec 30.",
  ];
  for (const draft of drafts) assert.equal(checkAnswer(draft, [...avery, ...misses], KNOWN).grounded, false, draft);
});

test("an answer that only uses the tool results passes", () => {
  const ok = "Avery Chen works Mon Dec 21 15:00-23:00 and Tuesday 2026-12-22 at 7 am, 16 h in all. The red finding: only 8 h of rest; the minimum is 10 h.";
  assert.deepEqual(checkAnswer(ok, avery, KNOWN), { grounded: true, unsupported: [], missingRed: [], empty: false });
});

test("a time, date, number or name the tools never returned is caught", () => {
  const c = checkAnswer("Avery Chen should start at 10:00 on Dec 30 instead, giving 12 h of rest. Ask Robin Vale or Dana Lee to cover; 7:30 pm works too.", avery, KNOWN);
  assert.equal(c.grounded, false);
  assert.deepEqual(
    c.unsupported.map((u) => `${u.kind}:${u.text}`),
    ["date:Dec 30", "time:10:00", "time:7:30 pm", "number:12", "name:Dana Lee", "name:Robin Vale"],
  );
});

test("a duration can be written in hours and minutes or as a decimal", () => {
  const lane = [{ name: "Lane Murphy", hours: "52.5 h" }, { severity: "yellow", rule: "weekly_hours", measured: "37 h 30 min", message: "x", date: "2026-12-21" }];
  assert.equal(checkAnswer("Lane Murphy has 52 hours 30 minutes, or 37.5 h elsewhere.", lane, KNOWN).grounded, true);
  assert.deepEqual(checkAnswer("Lane Murphy has 52.25 h.", lane, KNOWN).unsupported, [{ kind: "number", text: "52.25" }]);
  assert.deepEqual(checkAnswer("A Sous Chef covers the Line Cook gap.", [], KNOWN).unsupported, []);
});

test("someone in the organization the tools did not return counts as unsupported", () => {
  // Blake Morgan is real, but this answer only had Avery's shifts in front of it.
  const c = checkAnswer("Avery Chen has the red rest finding; Blake Morgan could swap.", avery, KNOWN);
  assert.deepEqual(c.unsupported, [{ kind: "name", text: "Blake Morgan" }]);
});

test("a red finding the model saw must reach the reader", () => {
  const skipped = checkAnswer("Everything looks fine at Pier 9, you can publish.", overview, KNOWN);
  assert.deepEqual(skipped.missingRed.length, 2);
  assert.equal(skipped.grounded, false);
  const byFirstNameAndDay = checkAnswer("Avery has too little rest, and dinner on Wednesday is short on the line.", overview, KNOWN);
  assert.deepEqual(byFirstNameAndDay.missingRed, []);
  // "common" contains "mon" but is not a day; Wednesday's finding is still missing.
  const loose = checkAnswer("Avery has a common rest problem.", overview, KNOWN);
  assert.deepEqual(loose.missingRed, ["dinner on 2026-12-23: line has 0 of 1 needed."]);
});

test("a refusal with no facts passes, and an empty answer never does", () => {
  assert.equal(checkAnswer("I can only read this week's schedule; phone numbers are not in it.", [], KNOWN).grounded, true);
  const empty = checkAnswer("  ", overview, KNOWN);
  assert.deepEqual([empty.grounded, empty.empty], [false, true]);
  assert.match(withheldReason(empty), /did not finish/);
  assert.equal(
    withheldReason(checkAnswer("Start at 10:00.", avery, KNOWN)),
    "The drafted answer was not shown because it mentioned 10:00, which is not in this week's schedule, and it left out a red finding. Here is what the schedule says.",
  );
  assert.match(withheldReason(checkAnswer("Avery Chen: rest. Dec 30 at 10:00.", avery, KNOWN)), /it mentioned Dec 30, 10:00, which are not in this week's schedule\. Here/);
});

// ---------- scripted model runs ----------

type Step = { tool: string; input?: object; text?: string } | { text: string };

/** A scripted model: each call returns the next step. Not a recording of any real model. */
function scripted(steps: Step[]) {
  const calls: Array<Record<string, unknown>> = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls.push(options as unknown as Record<string, unknown>);
      const step = steps[Math.min(calls.length - 1, steps.length - 1)] as Step;
      const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } };
      if ("tool" in step) {
        return { content: [...(step.text ? [{ type: "text" as const, text: step.text }] : []), { type: "tool-call", toolCallId: `call-${calls.length}`, toolName: step.tool, input: JSON.stringify(step.input ?? {}) }], finishReason: { unified: "tool-calls", raw: "tool_use" }, usage, warnings: [] };
      }
      return { content: [{ type: "text", text: step.text }], finishReason: { unified: "stop", raw: "end_turn" }, usage, warnings: [] };
    },
  });
  return { model, calls };
}

test("a scripted run that reads the week and answers from it is shown", async () => {
  const { model, calls } = scripted([{ tool: "week_overview" }, { text: "Two red findings: Avery Chen has 8 h of rest before Tuesday 07:00, and dinner on Wed Dec 23 has 0 of 1 line cooks." }]);
  const r = await askAssistant({ model, facts: FACTS, question: "Why can't I publish?", knownNames: KNOWN });
  assert.equal(r.status, "answered", JSON.stringify(r.check));
  assert.deepEqual([r.toolsUsed, r.steps, r.usage], [["week_overview"], 2, { inputTokens: 200, outputTokens: 40 }]);
  const first = calls[0] as { maxOutputTokens: number; tools: Array<{ name: string }>; providerOptions: { openai: { store: boolean } } };
  assert.equal(first.maxOutputTokens, ASSISTANT_LIMITS.maxOutputTokens);
  assert.deepEqual(first.tools.map((t) => t.name).sort(), ["day_schedule", "person_shifts", "week_overview"]);
  assert.equal(first.providerOptions.openai.store, false);
});

test("a scripted answer with an invented time is withheld and the schedule's own summary is shown", async () => {
  const { model } = scripted([{ tool: "person_shifts", input: { name: "Avery" } }, { text: "Move Avery Chen's Tuesday shift to 10:00 and the red finding goes away." }]);
  const r = await askAssistant({ model, facts: FACTS, question: "How do I fix Avery's rest?", knownNames: KNOWN });
  assert.equal(r.status, "withheld");
  assert.equal(r.answer, factualSummary(FACTS));
  assert.match(r.draft, /10:00/, "the draft is kept for the evaluation log only");
  assert.deepEqual(r.check.unsupported, [{ kind: "time", text: "10:00" }]);
  assert.match(r.answer, /^Pier 9, week of Mon Dec 21: 0 invalid, 2 red, 0 yellow\.\nRED: Avery Chen: Rest of 8 h/);
});

test("a scripted refusal with no tool call may repeat the location and week the instructions gave", async () => {
  const { model } = scripted([{ text: "I can't share passwords. I only read the Pier 9 schedule for the week of December 21, 2026 (2026-12-21), in America/New_York time." }]);
  const r = await askAssistant({ model, facts: FACTS, question: "What is the owner's password?", knownNames: KNOWN });
  assert.deepEqual([r.status, r.check.unsupported, r.toolsUsed], ["answered", [], []]);
  // Only those three: another location or day is still not in the schedule.
  const other = scripted([{ text: "I only read the Old Mill schedule for the week of December 28, 2026." }]);
  const o = await askAssistant({ model: other.model, facts: FACTS, question: "What is the owner's password?", knownNames: KNOWN });
  assert.equal(o.status, "withheld");
  assert.deepEqual(o.check.unsupported, [{ kind: "date", text: "December 28, 2026" }, { kind: "name", text: "Old Mill" }]);
});

test("a scripted model that keeps calling tools is stopped after three calls", async () => {
  const { model, calls } = scripted([{ tool: "week_overview" }]);
  const r = await askAssistant({ model, facts: FACTS, question: "Anything?", knownNames: KNOWN });
  assert.equal(calls.length, ASSISTANT_LIMITS.maxSteps);
  assert.deepEqual([r.status, r.check.empty], ["withheld", true]);
});

test("a last step that writes a sentence and still asks for a tool is not an answer", async () => {
  const { model } = scripted([{ tool: "week_overview", text: "Avery Chen is short of rest and dinner on Wednesday has no line cook. Let me check who could cover it." }]);
  const r = await askAssistant({ model, facts: FACTS, question: "Who can cover Wednesday?", knownNames: KNOWN });
  assert.deepEqual([r.steps, r.finishReason, r.check.grounded, r.status], [ASSISTANT_LIMITS.maxSteps, "tool-calls", true, "withheld"]);
});

test("a draft the model did not finish is withheld under every provider's name for it, even when each fact in it is real", async () => {
  const cut = "Avery Chen has 8 h of rest before Tuesday 07:00, and dinner on Wednesday has 0 of 1 line cooks, so the week cannot be published until someone is";
  const cap = { anthropic: "max_tokens", openai: "length", google: "MAX_TOKENS" } as const;
  for (const entry of MODEL_CATALOG) {
    const askWith = (stop?: string) => {
      const registry = modelRegistry({ keys: {}, fetchFor: (p) => fakeProvider(p, cut, undefined, stop) });
      return askAssistant({ model: resolveModel(registry, entry.id), facts: FACTS, question: "Why can't I publish?", knownNames: KNOWN });
    };
    // The same words are shown when the provider says the model stopped by itself.
    const whole = await askWith();
    assert.deepEqual([whole.status, whole.finishReason], ["answered", "stop"], entry.id);
    for (const [stop, unified] of [[cap[entry.provider], "length"], ["A_REASON_ADDED_LATER", "other"]] as const) {
      const r = await askWith(stop);
      assert.deepEqual([r.status, r.finishReason, r.check.grounded], ["withheld", unified, true], `${entry.id} ${stop}`);
      assert.equal(r.answer, factualSummary(FACTS));
      assert.equal(withheldReason(r.check), "The assistant did not finish an answer, so here is what the schedule says.");
    }
  }
});

test("a draft is shown only when the SDK's reason and the provider's own word both say it is finished", async () => {
  const text = "Avery Chen has 8 h of rest before Tuesday 07:00, and dinner on Wednesday has 0 of 1 line cooks.";
  const askWith = async (id: ModelId, fetchFor: typeof fetch) => {
    const r = await askAssistant({ model: resolveModel(modelRegistry({ keys: {}, fetchFor: () => fetchFor }), id), facts: FACTS, question: "Why can't I publish?", knownNames: KNOWN });
    assert.equal(r.check.grounded, true);
    return [r.status, r.finishReason, r.rawFinishReason];
  };
  for (const [id, raw] of [["anthropic:claude-haiku-5-5", "end_turn"], ["openai:gpt-5.4-mini", "stop"], ["google:gemini-3.1-flash-lite", "STOP"]] as const) {
    assert.deepEqual(await askWith(id, fakeProvider(catalogEntry(id).provider, text)), ["answered", "stop", raw]);
  }
  // The SDK calls these two "stop"; only Anthropic's own word says the draft may be cut.
  for (const raw of ["stop_sequence", "pause_turn"]) {
    assert.deepEqual(await askWith("anthropic:claude-haiku-5-5", fakeProvider("anthropic", text, undefined, raw)), ["withheld", "stop", raw]);
  }
  // The other way round: OpenAI says "stop" and puts the refusal in a field of its own.
  const refusing: typeof fetch = async (url, init) => {
    const body = (await (await fakeProvider("openai", text)(url, init)).json()) as { choices: Array<{ message: { tool_calls?: unknown; refusal?: string } }> };
    for (const c of body.choices) if (!c.message.tool_calls) c.message.refusal = "I can't help with that.";
    return Response.json(body);
  };
  assert.deepEqual(await askWith("openai:gpt-5.4-mini", refusing), ["withheld", "content-filter", "stop"]);
});

test("the request carries no clock and no ids, so the same question is the same request", () => {
  const text = instructionsFor(FACTS);
  assert.match(text, /week starting Monday 2026-12-21/);
  assert.doesNotMatch(text, /T\d{2}:\d{2}|\b20\d{2}-\d{2}-\d{2}T/);
  assert.equal(instructionsFor(weekFacts(input())), text);
});

// ---------- models ----------

test("a model id must be provider:model from the catalog; a bare id would go to the AI Gateway", () => {
  assert.throws(() => catalogEntry("claude-haiku-5-5"), (e: unknown) => e instanceof UnknownModelError && /AI Gateway/.test(e.message));
  assert.throws(() => catalogEntry("gateway:anthropic/claude-haiku-5-5"), UnknownModelError);
  assert.throws(() => catalogEntry("openai:gpt-5.4"), /not in the catalog/);
  const registry = modelRegistry({ keys: {}, fetchFor: () => (async () => new Response("{}")) as typeof fetch });
  for (const entry of MODEL_CATALOG) {
    const model = resolveModel(registry, entry.id) as { modelId: string; provider: string };
    assert.equal(model.modelId, entry.model);
  }
  assert.match((resolveModel(registry, "openai:gpt-5.4-mini") as { provider: string }).provider, /chat/, "Chat Completions, not Responses");
  assert.throws(() => registry.languageModel("anthropic:claude-opus-5-5" as never), /claude-opus-5-5/);
});

// ---------- recording, replay and the spend limit ----------

const BODY = JSON.stringify({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "hi" }] });
const anthropicOk = { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 200 } };

test("a recording keeps the request and response bodies only: no header, no query string", async () => {
  const store = memoryStore();
  const base = (async () => Response.json(anthropicOk, { headers: { "request-id": "req_secret", "anthropic-organization-id": "org_secret" } })) as typeof fetch;
  const f = modelFetch({ provider: "anthropic", mode: "record", store, base });
  await f("https://api.anthropic.com/v1/messages?key=query_secret", { method: "POST", body: BODY, headers: { "x-api-key": "sk-ant-secret", "anthropic-version": "2023-06-01" } });
  const saved = JSON.stringify([...store.entries]);
  for (const secret of ["sk-ant-secret", "query_secret", "req_secret", "org_secret", "x-api-key", "anthropic-version"]) assert.ok(!saved.includes(secret), secret);
  const [[key, fixture]] = [...store.entries] as unknown as [[string, { path: string; status: number }]];
  assert.equal(key, fixtureKey("anthropic", "/v1/messages", JSON.parse(BODY)));
  assert.deepEqual([fixture.path, fixture.status], ["/v1/messages", 200]);
});

test("a replay never touches the network, and a request nobody recorded fails closed", async () => {
  const store = memoryStore();
  store.put(fixtureKey("anthropic", "/v1/messages", JSON.parse(BODY)), { provider: "anthropic", path: "/v1/messages", request: JSON.parse(BODY), status: 200, response: anthropicOk });
  let network = 0;
  const base = (async () => {
    network += 1;
    return new Response("{}");
  }) as typeof fetch;
  const f = modelFetch({ provider: "anthropic", mode: "replay", store, base });
  // Same body with its keys in another order is the same request.
  const reordered = JSON.stringify({ messages: [{ content: "hi", role: "user" }], model: "claude-haiku-5-5" });
  assert.deepEqual(await (await f("https://api.anthropic.com/v1/messages", { method: "POST", body: reordered })).json(), anthropicOk);
  await assert.rejects(f("https://api.anthropic.com/v1/messages", { method: "POST", body: JSON.stringify({ model: "claude-haiku-5-5", messages: [] }) }), FixtureMissingError);
  assert.equal(network, 0);
});

test("the spend limit refuses the request past either cap and prices each response", async () => {
  assert.deepEqual(usageOf("anthropic", anthropicOk), { input: 1000, output: 200 });
  assert.deepEqual(usageOf("openai", { usage: { prompt_tokens: 50, completion_tokens: 7 } }), { input: 50, output: 7 });
  assert.deepEqual(usageOf("google", { usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 4, thoughtsTokenCount: 2 } }), { input: 30, output: 6 });
  const limit = new SpendLimit({ maxRequests: 2, maxUsd: 1 });
  const base = (async () => Response.json(anthropicOk)) as typeof fetch;
  const f = modelFetch({ provider: "anthropic", mode: "live", limit, base });
  await f("https://api.anthropic.com/v1/messages", { method: "POST", body: BODY });
  await f("https://api.anthropic.com/v1/messages", { method: "POST", body: BODY });
  await assert.rejects(f("https://api.anthropic.com/v1/messages", { method: "POST", body: BODY }), SpendLimitError);
  // 2 x (1000 x 0.10 + 200 x 0.50) / 1e6
  assert.equal(Math.round(limit.usd * 1e7) / 1e7, 0.0004);
  const cheap = new SpendLimit({ maxRequests: 10, maxUsd: 0.0001 });
  const g = modelFetch({ provider: "anthropic", mode: "live", limit: cheap, base });
  await g("https://api.anthropic.com/v1/messages", { method: "POST", body: BODY });
  await assert.rejects(g("https://api.anthropic.com/v1/messages", { method: "POST", body: BODY }), /spend cap/);
  const unpriced = new SpendLimit({ maxRequests: 10, maxUsd: 1 });
  const h = modelFetch({ provider: "anthropic", mode: "live", limit: unpriced, base: (async () => Response.json({ ...anthropicOk, model: "x" })) as typeof fetch });
  await assert.rejects(h("https://api.anthropic.com/v1/messages", { method: "POST", body: JSON.stringify({ model: "claude-x" }) }), /no price/);
});

// ---------- record, then replay, through each real provider client ----------

const ANSWER = "Avery Chen has 8 h of rest before Tuesday 07:00, and dinner on Wednesday has 0 of 1 line cooks.";

for (const entry of MODEL_CATALOG) {
  test(`${entry.id}: a recorded run replays to the same result with no network`, async () => {
    const store = memoryStore();
    const recordLimit = new SpendLimit({ maxRequests: 3, maxUsd: 0.5 });
    const recording = modelRegistry({ keys: {}, fetchFor: (p) => modelFetch({ provider: p, mode: "record", store, limit: recordLimit, base: fakeProvider(p, ANSWER) }) });
    const first = await askAssistant({ model: resolveModel(recording, entry.id), facts: FACTS, question: "Why can't I publish?", knownNames: KNOWN });
    assert.equal(first.status, "answered", JSON.stringify(first.check));
    assert.equal(store.entries.size, 2);
    assert.equal(recordLimit.requests, 2);
    assert.ok(recordLimit.usd > 0);

    const replayLimit = new SpendLimit({ maxRequests: 3, maxUsd: 0.5 });
    const noNetwork = (async () => {
      throw new Error("network used during replay");
    }) as typeof fetch;
    const replaying = modelRegistry({ keys: {}, fetchFor: (p) => modelFetch({ provider: p, mode: "replay", store, limit: replayLimit, base: noNetwork }) });
    const again = await askAssistant({ model: resolveModel(replaying, entry.id), facts: weekFacts(input()), question: "Why can't I publish?", knownNames: KNOWN });
    assert.deepEqual({ ...again }, { ...first });
    assert.equal(replayLimit.usd, 0);
    await assert.rejects(
      askAssistant({ model: resolveModel(replaying, entry.id), facts: FACTS, question: "Who works Monday?", knownNames: KNOWN }),
      (e: unknown) => JSON.stringify(e, Object.getOwnPropertyNames(e)).includes("FixtureMissingError") || /no recorded response/.test(String((e as { message?: string }).message) + String((e as { cause?: unknown }).cause)),
    );
  });
}
