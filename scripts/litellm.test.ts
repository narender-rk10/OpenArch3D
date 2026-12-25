import { describe, expect, it } from 'vitest';
import { liteLlmConfig, providersOn } from './litellm.js';

describe('F-247 LiteLLM settings from .env', () => {
  const known = new Set(['gemini', 'anthropic', 'ollama', 'together_ai']);

  it('turns on each provider that has a key or an address, and nothing else', () => {
    const on = providersOn({ GEMINI_API_KEY: 'g-secret', TOGETHER_AI_API_KEY: 't', ANTHROPIC_API_KEY: ' ', OLLAMA_API_BASE: 'http://127.0.0.1:11434', OPENARCH3D_LLM_API_KEY: 'x', SOMETHING_API_KEY: 'y' }, known);
    expect(on).toEqual([{ provider: 'gemini', key: 'GEMINI_API_KEY' }, { provider: 'ollama', base: 'OLLAMA_API_BASE' }, { provider: 'together_ai', key: 'TOGETHER_AI_API_KEY' }]);
  });

  it('names the keys and never writes them', () => {
    const text = JSON.stringify(liteLlmConfig(providersOn({ GEMINI_API_KEY: 'g-secret' }, known)));
    expect(text).toContain('os.environ/GEMINI_API_KEY');
    expect(text).toContain('gemini/*');
    expect(text).not.toContain('g-secret');
  });
});
