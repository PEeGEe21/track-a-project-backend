import {
  TextGenerationProvider,
  TextGenerationProviderError,
  TextGenerationRequest,
  TextGenerationResponse,
} from './text-generation.provider';

export class OllamaTextGenerationProvider implements TextGenerationProvider {
  readonly name = 'ollama';

  get model() {
    return process.env.OLLAMA_AI_MODEL ?? 'gemma3:4b';
  }

  isConfigured() {
    return true;
  }

  async generate(
    request: TextGenerationRequest,
  ): Promise<TextGenerationResponse> {
    const baseUrl = process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
    const url = new URL('api/chat', baseUrl.replace(/\/?$/, '/'));
    const timeout = Number(process.env.OLLAMA_TIMEOUT ?? 120_000);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          stream: false,
          messages: [
            { role: 'system', content: request.instructions },
            { role: 'user', content: request.input },
          ],
        }),
      });
    } catch (error) {
      throw new TextGenerationProviderError(
        503,
        error?.name === 'TimeoutError'
          ? 'provider_timeout'
          : 'provider_network_error',
      );
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.error) {
      const status = response.ok ? Number(body.error.code) : response.status;
      throw new TextGenerationProviderError(
        status === 402 || status === 429 ? status : status >= 500 ? 503 : 502,
        status === 402
          ? 'provider_quota_exceeded'
          : status === 429
            ? 'provider_rate_limit_exceeded'
            : status >= 500
              ? 'provider_unavailable'
              : 'provider_request_failed',
      );
    }
    const text = body?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      throw new TextGenerationProviderError(503, 'provider_empty_response');
    }
    const inputTokens = body.prompt_eval_count;
    const outputTokens = body.eval_count;
    return {
      text: text.trim(),
      model: body.model ?? request.model,
      ...(typeof inputTokens === 'number' &&
        typeof outputTokens === 'number' && {
          usage: { inputTokens, outputTokens },
        }),
    };
  }
}
