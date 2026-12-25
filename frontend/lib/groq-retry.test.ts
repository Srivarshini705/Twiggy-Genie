import { describe, expect, it, vi } from 'vitest';
import {
  createGroqRetryDiagnostics,
  createGroqRetryFetch,
} from './groq-retry';

describe('Groq retry fetch', () => {
  it('retries rate limits after the Retry-After delay and records recovery', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '2' },
      }))
      .mockResolvedValueOnce(new Response('ok'));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, {
      fetchImpl,
      sleep,
      random: () => 0,
    });

    const response = await request('https://api.groq.com/openai/v1/chat/completions');

    expect(await response.text()).toBe('ok');
    expect(sleep).toHaveBeenCalledWith(2_000, expect.any(AbortSignal));
    expect(diagnostics).toEqual({
      retryAttempts: 1,
      networkFailures: 0,
      rateLimitResponses: 1,
      transientServerErrors: 0,
      exhausted: false,
      finalStatus: 200,
    });
  });

  it('stops after the configured retry count and marks persistent 5xx errors exhausted', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response('unavailable', { status: 503 }),
    );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, {
      maxRetries: 2,
      fetchImpl,
      sleep,
      random: () => 0.5,
    });

    const response = await request('https://api.groq.com/openai/v1/chat/completions');

    expect(response.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([300, 600]);
    expect(diagnostics).toEqual({
      retryAttempts: 2,
      networkFailures: 0,
      rateLimitResponses: 0,
      transientServerErrors: 3,
      exhausted: true,
      finalStatus: 503,
    });
  });

  it('honors an HTTP-date Retry-After value', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const now = Math.floor(Date.now() / 1_000) * 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': new Date(now + 5_000).toUTCString() },
      }))
      .mockResolvedValueOnce(new Response('ok'));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, { fetchImpl, sleep });

    try {
      const response = await request('https://api.groq.com/openai/v1/chat/completions');

      expect(await response.text()).toBe('ok');
      expect(sleep).toHaveBeenCalledWith(5_000, expect.any(AbortSignal));
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not retry before an over-limit Retry-After delay and preserves the 429 fallback', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '30' },
      }),
    );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, {
      fetchImpl,
      sleep,
      maxDelayMs: 10_000,
    });

    const response = await request('https://api.groq.com/openai/v1/chat/completions');

    expect(response.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(diagnostics).toEqual({
      retryAttempts: 0,
      networkFailures: 0,
      rateLimitResponses: 1,
      transientServerErrors: 0,
      exhausted: true,
      finalStatus: 429,
    });
  });

  it('retries transient network errors and records the failure', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const fetchImpl = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('ok'));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, {
      fetchImpl,
      sleep,
      random: () => 0,
    });

    const response = await request('https://api.groq.com/openai/v1/chat/completions');

    expect(await response.text()).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(150, expect.any(AbortSignal));
    expect(diagnostics).toEqual({
      retryAttempts: 1,
      networkFailures: 1,
      rateLimitResponses: 0,
      transientServerErrors: 0,
      exhausted: false,
      finalStatus: 200,
    });
  });

  it('propagates non-transient errors without retrying', async () => {
    const diagnostics = createGroqRetryDiagnostics();
    const error = new Error('invalid request');
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(error);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const request = createGroqRetryFetch(diagnostics, { fetchImpl, sleep });

    await expect(
      request('https://api.groq.com/openai/v1/chat/completions'),
    ).rejects.toBe(error);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
