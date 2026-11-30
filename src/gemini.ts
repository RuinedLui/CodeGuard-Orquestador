import { setTimeout as wait } from 'node:timers/promises';
import { envInt } from './env.js';
import { RequestGate } from './limiter.js';
import { type ModelAdapter, type ModelRequest, type ModelResponse } from './types.js';

interface GeminiApiResponse {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string }[] };
  }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  error?: { message?: string };
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

export class GeminiModel implements ModelAdapter {
  private static daily = { date: "", attempts: 0 };
  private static gates = new Map<string, RequestGate>();
  private readonly dailyMax: number;
  private readonly gate: RequestGate;
  private readonly key: string;
  private readonly model: string;
  private readonly retries: number;
  private readonly timeoutMs: number;
  constructor(options: { apiKey?: string; model?: string; minIntervalMs?: number; retries?: number; timeoutMs?: number } = {}) {
    this.key = options.apiKey ?? process.env.GEMINI_API_KEY ?? '';
    this.model = options.model ?? process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite';
    this.retries = options.retries ?? envInt('GEMINI_MAX_RETRIES', 2, 0, 4);
    this.dailyMax = envInt('GEMINI_MAX_DAILY_REQUESTS', 100, 1, 100000);
    this.timeoutMs = options.timeoutMs ?? envInt('GEMINI_REQUEST_TIMEOUT_MS', 45000, 5000, 120000);
    const minIntervalMs = options.minIntervalMs ?? envInt('GEMINI_MIN_INTERVAL_MS', 4500, 0, 60000);
    // Reuse the process-local throttle across separate audits using the same model.
    const gateKey = `${this.model}:${minIntervalMs}`;
    this.gate = GeminiModel.gates.get(gateKey) ?? new RequestGate(minIntervalMs);
    GeminiModel.gates.set(gateKey, this.gate);
    if (!this.key) throw new Error('GEMINI_API_KEY missing; use --dry-run or set it in .env');
    if (!/^[A-Za-z0-9._-]+$/.test(this.model)) throw new Error('Invalid Gemini model id');
  }
  async generate(request: ModelRequest): Promise<ModelResponse> {
    return this.gate.run(async () => {
      let lastError: Error | undefined;
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        try {
          const today = new Date().toISOString().slice(0, 10);
          if (GeminiModel.daily.date !== today) GeminiModel.daily = { date: today, attempts: 0 };
          if (GeminiModel.daily.attempts >= this.dailyMax) {
            throw new Error(`Local daily Gemini attempt budget (${this.dailyMax}) reached`);
          }
          GeminiModel.daily.attempts++;
          const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: request.system }] },
              contents: [{ role: 'user', parts: [{ text: request.prompt }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 4096 }
            }),
            signal: AbortSignal.timeout(this.timeoutMs)
          });
          const raw = (await response.json()) as GeminiApiResponse;
          if (!response.ok) {
            const msg = (raw.error?.message ?? response.statusText).slice(0, 240);
            const retriable = response.status === 429 || response.status >= 500;
            if (retriable && attempt < this.retries) { await wait(Math.min(12000, 1500 * (2 ** attempt))); continue; }
            throw new Error(`Gemini HTTP ${response.status}: ${msg}`);
          }
          const candidate = raw.candidates?.[0];
          const finishReason = candidate?.finishReason ?? raw.promptFeedback?.blockReason ?? 'UNKNOWN';
          const content = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
          if (!content.trim()) {
            throw new Error(`Gemini returned an empty response (finishReason=${finishReason})`);
          }
          let json: unknown;
          try {
            json = JSON.parse(stripMarkdownFences(content));
          } catch {
            throw new Error(`Gemini returned invalid JSON (finishReason=${finishReason}, chars=${content.length})`);
          }
          const meta = raw.usageMetadata ?? {};
          return {
            json,
            model: this.model,
            finishReason,
            rawChars: content.length,
            usage: {
              inputTokens: meta.promptTokenCount ?? 0,
              outputTokens: meta.candidatesTokenCount ?? 0,
              totalTokens: meta.totalTokenCount ?? ((meta.promptTokenCount ?? 0) + (meta.candidatesTokenCount ?? 0))
            }
          };
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (attempt >= this.retries || !/fetch failed|timeout|aborted/i.test(lastError.message)) break;
          await wait(Math.min(10000, 1500 * (2 ** attempt)));
        }
      }
      throw lastError ?? new Error('Unknown Gemini failure');
    });
  }
}
