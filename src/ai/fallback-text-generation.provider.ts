import {
  TextGenerationProvider,
  TextGenerationProviderError,
  TextGenerationRequest,
} from './text-generation.provider';

export class FallbackTextGenerationProvider implements TextGenerationProvider {
  constructor(
    private readonly primary: TextGenerationProvider,
    private readonly fallback: TextGenerationProvider,
  ) {}

  get name() {
    return this.primary.name;
  }

  get model() {
    return this.primary.model;
  }

  isConfigured() {
    return this.primary.isConfigured() || this.fallback.isConfigured();
  }

  async generate(request: TextGenerationRequest) {
    try {
      return await this.primary.generate(request);
    } catch (error) {
      const recoverable =
        error instanceof TextGenerationProviderError &&
        [402, 429, 503].includes(error.status);
      if (!recoverable || !this.fallback.isConfigured()) throw error;
      const result = await this.fallback.generate({
        ...request,
        model: this.fallback.model,
      });
      return { ...result, provider: this.fallback.name };
    }
  }
}
