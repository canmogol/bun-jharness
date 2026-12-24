// Step C, models: the two stream formats, read piece by piece through the host proxy.
export interface Reply { text: string; thinking: string; stopReason: string; inputTokens: number; outputTokens: number }
export class ModelError extends Error { constructor(message: string, readonly retryable: boolean) { super(message); } }
type Json = Record<string, any>;

const LONGEST = 8 << 20;

/** Server-sent events: the data of each, joined over lines, whatever pieces they arrive in. */
export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const utf8 = new TextDecoder();
  let rest = "", data: string[] = [];
  for await (const piece of body) {
    rest += utf8.decode(piece, { stream: true });
    if (rest.length > LONGEST) throw new ModelError("the stream has a line that is too long", false);
    const lines = rest.split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop()!;
    for (const l of lines) {
      if (l === "") { if (data.length) yield data.join("\n"); data = []; }
      else if (l.startsWith("data:")) data.push(l.slice(l[5] === " " ? 6 : 5));
    }
  }
  if (rest.startsWith("data:")) data.push(rest.slice(5).trimStart());
  if (data.length) yield data.join("\n");
}

async function post(url: string, proxy: string, headers: Record<string, string>, body: Json, signal: AbortSignal, named = false): Promise<ReadableStream<Uint8Array>> {
  const r = await fetch(url, { method: "POST", proxy, signal, redirect: "error", headers: { "content-type": "application/json", accept: "text/event-stream", ...headers }, body: JSON.stringify(body) });
  if (r.ok && r.body) return r.body;
  const text = (await r.text()).slice(0, 64 << 10);
  let message = text;
  try { const j = JSON.parse(text) as Json; message = named && j["error"]?.type ? `${j["error"].type}: ${j["error"].message}` : (j["error"]?.message ?? j["message"] ?? text); } catch { /* plain text */ }
  throw new ModelError(`HTTP ${r.status}: ${message}`, r.status === 429 || r.status >= 500);
}

export async function anthropic(base: string, proxy: string, prompt: string, add: (s: string) => void, signal: AbortSignal): Promise<Reply> {
  const r: Reply = { text: "", thinking: "", stopReason: "", inputTokens: 0, outputTokens: 0 };
  const body = await post(base + "/v1/messages", proxy, { "x-api-key": "fake", "anthropic-version": "2023-06-01" }, { model: "m", max_tokens: 100, stream: true, messages: [{ role: "user", content: prompt }] }, signal, true);
  for await (const e of events(body)) {
    const j = JSON.parse(e) as Json;
    if (j["type"] === "error") throw new ModelError(`Anthropic error: ${j["error"].type}: ${j["error"].message}`, ["overloaded_error", "api_error", "rate_limit_error"].includes(j["error"].type));
    const d = j["delta"] ?? {}, u = j["usage"] ?? j["message"]?.usage;
    if (d.type === "text_delta") { r.text += d.text; add(d.text); }
    if (d.type === "thinking_delta") r.thinking += d.thinking;
    if (d.stop_reason) r.stopReason = d.stop_reason;
    if (u?.input_tokens !== undefined) r.inputTokens = u.input_tokens;
    if (u?.output_tokens !== undefined) r.outputTokens = u.output_tokens;
  }
  return r;
}

export async function openai(base: string, proxy: string, prompt: string, add: (s: string) => void, signal: AbortSignal): Promise<Reply> {
  const r: Reply = { text: "", thinking: "", stopReason: "", inputTokens: 0, outputTokens: 0 };
  const body = await post(base + "/chat/completions", proxy, { authorization: "Bearer fake" }, { model: "m", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: prompt }] }, signal);
  for await (const e of events(body)) {
    if (e === "[DONE]") break;
    const j = JSON.parse(e) as Json, c = j["choices"]?.[0];
    if (j["error"]) throw new ModelError(j["error"].message, false);
    if (c?.delta?.content) { r.text += c.delta.content; add(c.delta.content); }
    if (c?.delta?.reasoning_content) r.thinking += c.delta.reasoning_content;
    if (c?.finish_reason) r.stopReason = c.finish_reason;
    if (j["usage"]) { r.inputTokens = j["usage"].prompt_tokens; r.outputTokens = j["usage"].completion_tokens; }
  }
  return r;
}
