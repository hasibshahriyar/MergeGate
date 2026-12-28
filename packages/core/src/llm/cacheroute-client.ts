import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmGatewayPort,
} from '../domain/ports.js';

export interface CacheRouteClientConfig {
  baseUrl: string;
  apiKey: string;
  defaultModel?: string;
  fetchFn?: typeof fetch;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/**
 * OpenAI-compatible LLM adapter routing all MergeGate reasoning calls through
 * CacheRoute (L1 Redis exact cache, L2 pgvector semantic cache & failover).
 */
export class CacheRouteClient implements LlmGatewayPort {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: CacheRouteClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.defaultModel = config.defaultModel ?? 'cr-smart';
    this.fetchFn = config.fetchFn ?? fetch;
  }

  public async complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const endpoint = `${this.baseUrl}/v1/chat/completions`;
    const body: Record<string, unknown> = {
      model: request.model || this.defaultModel,
      messages: request.messages,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 1536,
      stream: false,
    };

    if (request.responseFormat === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    const started = Date.now();
    const res = await this.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request.timeoutMs ?? 12_000),
    });

    const elapsedMs = Math.max(0, Date.now() - started);

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `CacheRoute request failed (${res.status}): ${errText.slice(0, 240) || res.statusText}`,
      );
    }

    const data = (await res.json()) as OpenAiChatResponse;
    const content = data.choices?.[0]?.message?.content ?? '';
    const promptTokens = data.usage?.prompt_tokens ?? 0;
    const completionTokens = data.usage?.completion_tokens ?? 0;
    const totalTokens = data.usage?.total_tokens ?? promptTokens + completionTokens;

    const cacheTier = res.headers.get('x-cacheroute-cache') ?? 'MISS';
    const provider = res.headers.get('x-cacheroute-provider') ?? 'cacheroute';
    const headerLatency = Number.parseFloat(res.headers.get('x-cacheroute-latency-ms') ?? '');
    const latencyMs =
      Number.isFinite(headerLatency) && headerLatency >= 0 ? headerLatency : elapsedMs;

    return {
      content,
      provider,
      cacheTier,
      latencyMs,
      promptTokens,
      completionTokens,
      totalTokens,
    };
  }
}
