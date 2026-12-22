import { describe, expect, it } from 'vitest';
import Groq from 'groq-sdk';
import {
  createAgentClient,
  DEFAULT_GROQ_MODEL,
} from '../src/agent/client.js';

describe('agent provider selection', () => {
  it('falls back to the deterministic handler when no Groq key is configured', () => {
    expect(createAgentClient(undefined)).toEqual({
      provider: 'deterministic',
      model: null,
      client: null,
    });
    expect(createAgentClient('   ')).toEqual({
      provider: 'deterministic',
      model: null,
      client: null,
    });
  });

  it('creates a Groq client with the default model when a key is configured', () => {
    const config = createAgentClient('test-groq-key');

    expect(config.provider).toBe('groq');
    if (config.provider !== 'groq') throw new Error('Expected Groq provider');
    expect(config.model).toBe(DEFAULT_GROQ_MODEL);
    expect(config.client).toBeInstanceOf(Groq);
  });

  it('uses the optional configured model without making a network request', () => {
    const config = createAgentClient('test-groq-key', 'custom-model');

    expect(config.provider).toBe('groq');
    if (config.provider !== 'groq') throw new Error('Expected Groq provider');
    expect(config.model).toBe('custom-model');
    expect(config.client).toBeInstanceOf(Groq);
  });
});
