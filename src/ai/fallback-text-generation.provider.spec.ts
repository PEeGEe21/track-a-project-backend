import { FallbackTextGenerationProvider } from './fallback-text-generation.provider';
import { TextGenerationProviderError } from './text-generation.provider';

describe('AI provider fallback', () => {
  const request = {
    model: 'primary-model',
    input: 'A test meeting',
    instructions: 'Extract tasks',
    timeoutMs: 1000,
  };
  const primary = {
    name: 'openai',
    model: request.model,
    isConfigured: () => true,
    generate: jest.fn(),
  };
  const fallback = {
    name: 'huggingface',
    model: 'fallback-model',
    isConfigured: () => true,
    generate: jest.fn(),
  };

  beforeEach(() => jest.resetAllMocks());

  it('uses the fallback model and identifies the provider on quota exhaustion', async () => {
    primary.generate.mockRejectedValue(
      new TextGenerationProviderError(402, 'provider_quota_exceeded'),
    );
    fallback.generate.mockResolvedValue({ text: '[]', model: fallback.model });
    const provider = new FallbackTextGenerationProvider(primary, fallback);

    await expect(provider.generate(request)).resolves.toEqual({
      text: '[]',
      model: fallback.model,
      provider: fallback.name,
    });
    expect(fallback.generate).toHaveBeenCalledWith({
      ...request,
      model: fallback.model,
    });
  });

  it('leaves request errors with the primary provider', async () => {
    const error = new TextGenerationProviderError(
      502,
      'provider_request_failed',
    );
    primary.generate.mockRejectedValue(error);
    const provider = new FallbackTextGenerationProvider(primary, fallback);

    await expect(provider.generate(request)).rejects.toBe(error);
    expect(fallback.generate).not.toHaveBeenCalled();
  });
});
