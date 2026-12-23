import { createHash } from "node:crypto";
import type { ProviderName } from "../../src/server/assistant/models.ts";

/** True once the conversation sent to the provider already carries a tool result. */
const hasToolResult = (body: string) => /"tool_result"|"role":"tool"|"functionResponse"/.test(body);

/**
 * Fake provider endpoints in each provider's own response format: a request without a
 * tool result gets a week_overview call, one with a tool result gets `text`. Ids come
 * from the request body, so the same request always gets the same response, however
 * many calls came before it. `stop` replaces the provider's own word for "finished" on
 * the reply. Not output from any real model.
 */
export function fakeProvider(provider: ProviderName, text: string, counter: { calls: number } = { calls: 0 }, stop?: string): typeof fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    counter.calls += 1;
    const body = String(init?.body ?? "");
    const n = createHash("sha256").update(body).digest("hex").slice(0, 12);
    const toolStep = !hasToolResult(body);
    if (provider === "anthropic") {
      return Response.json({
        id: `msg_${n}`, type: "message", role: "assistant", model: "claude-haiku-5-5",
        content: toolStep ? [{ type: "tool_use", id: `toolu_${n}`, name: "week_overview", input: {} }] : [{ type: "text", text }],
        stop_reason: toolStep ? "tool_use" : (stop ?? "end_turn"), usage: { input_tokens: 900, output_tokens: 40 },
      });
    }
    if (provider === "openai") {
      return Response.json({
        id: `chatcmpl-${n}`, object: "chat.completion", created: 0, model: "gpt-5.4-mini",
        choices: [{ index: 0, finish_reason: toolStep ? "tool_calls" : (stop ?? "stop"), message: toolStep
          ? { role: "assistant", content: null, tool_calls: [{ id: `call_${n}`, type: "function", function: { name: "week_overview", arguments: "{}" } }] }
          : { role: "assistant", content: text } }],
        usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 },
      });
    }
    return Response.json({
      candidates: [{ index: 0, finishReason: toolStep ? "STOP" : (stop ?? "STOP"), content: { role: "model", parts: toolStep ? [{ functionCall: { name: "week_overview", args: {} } }] : [{ text }] } }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40, totalTokenCount: 940 },
    });
  }) as typeof fetch;
}

/** A provider that fails every request with `status`, counting the calls. */
export function failingProvider(status: number, counter: { calls: number }): typeof fetch {
  return (async () => {
    counter.calls += 1;
    return Response.json({ error: { message: "overloaded" } }, { status });
  }) as typeof fetch;
}
