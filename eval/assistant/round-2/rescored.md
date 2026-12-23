# Assistant evaluation, round 2, re-scored

The model responses are the ones recorded in round 2; nothing was sent to a provider again. They were scored again by later code, once, for these reasons:

1. answer.ts now shows a draft only when the model ended it on its own (finishReason "stop" in the AI SDK). Nothing read that field before, so a draft cut at the 600-token cap, one still asking for a tool at the last step, or one ended for a reason the SDK does not know could be shown when every fact in it was real. eval.ts keeps the reason with each entry and names it in the reports. All 36 recorded drafts ended on their own. Every request and every score is unchanged. (changed: answer 8d9ef8e754b9 → fa32a211c002, eval 1fedb4984cee → 01f98115254c)

Changed since the round was recorded (hash then, hash now):

- answer: 8d9ef8e754b9 → fa32a211c002
- eval: 1fedb4984cee → 01f98115254c

results.md keeps the scores as recorded. Request settings, unchanged by this: at most 3 steps and 600 output tokens per step, no retries; anthropic: no reasoning options sent (provider defaults); openai: store false, reasoningEffort none; google: thinking level minimal.

| Model | Shown | Withheld | Drafts meeting expectation |
|---|---|---|---|
| anthropic:claude-haiku-5-5 | 11/12 | 1 | 11/12 |
| openai:gpt-5.4-mini | 12/12 | 0 | 11/12 |
| google:gemini-3.1-flash-lite | 11/12 | 1 | 11/12 |

## Entries whose score changed

None: every entry scored the same as recorded.
