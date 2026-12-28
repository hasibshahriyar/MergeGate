export interface AsrTranscriptionRequest {
  wavBuffer: Buffer;
  language?: string;
  promptHint?: string;
  signal?: AbortSignal;
}

export interface AsrTranscriptionResult {
  transcript: string;
  provider: 'groq-whisper' | 'fallback';
  latencyMs: number;
}

export interface AsrTranscriberPort {
  transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult>;
}

export interface GroqWhisperClientOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetchFn?: typeof fetch;
}

/**
 * Groq Whisper ASR adapter (`whisper-large-v3-turbo`) using standard multipart FormData
 * and full AbortSignal propagation for barge-in cancellation.
 */
export class GroqWhisperClient implements AsrTranscriberPort {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: GroqWhisperClientOptions) {
    if (!options.apiKey || options.apiKey.trim().length === 0) {
      throw new Error('GROQ_API_KEY is required for GroqWhisperClient.');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (
      options.baseUrl ?? 'https://api.groq.com/openai/v1/audio/transcriptions'
    ).replace(/\/$/, '');
    this.model = options.model ?? 'whisper-large-v3-turbo';
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public async transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
    const startedAt = Date.now();
    const formData = new FormData();
    const audioBytes = new Uint8Array(request.wavBuffer);
    formData.append('file', new Blob([audioBytes], { type: 'audio/wav' }), 'utterance.wav');
    formData.append('model', this.model);
    formData.append('response_format', 'json');
    formData.append('temperature', '0');
    if (request.language) {
      formData.append('language', request.language);
    }
    if (request.promptHint) {
      formData.append('prompt', request.promptHint.slice(0, 400));
    }

    const response = await this.fetchFn(this.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: formData,
      signal: request.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(
        `Groq Whisper transcription failed (${response.status}): ${errorText.slice(0, 200)}`,
      );
    }

    const json = (await response.json()) as { text?: unknown };
    const transcript = typeof json.text === 'string' ? json.text.trim() : '';

    return {
      transcript,
      provider: 'groq-whisper',
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }
}
