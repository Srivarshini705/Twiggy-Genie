export type GroqRetryDiagnostics = {
  retryAttempts: number;
  networkFailures: number;
  rateLimitResponses: number;
  transientServerErrors: number;
  exhausted: boolean;
  finalStatus: number | null;
};

type RetryOptions = {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  fetchImpl?: typeof fetch;
  random?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal | null) => Promise<void>;
};

function retryAfterMilliseconds(value: string | null, now: number): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

function abortableSleep(milliseconds: number, signal: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTransientFetchError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return false;
  if (error.name === 'TypeError' || error.name === 'FetchError') return true;
  if (
    typeof error.code === 'string' &&
    ['ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH'].includes(
      error.code,
    )
  ) {
    return true;
  }
  return error.cause !== error && isTransientFetchError(error.cause);
}

export function createGroqRetryFetch(
  diagnostics: GroqRetryDiagnostics,
  options: RetryOptions = {},
): typeof fetch {
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 300;
  const maxDelayMs = options.maxDelayMs ?? 10_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? abortableSleep;

  return async (input, init) => {
    const request = new Request(input, init);
    let retryCount = 0;

    while (true) {
      if (retryCount > 0) diagnostics.retryAttempts += 1;
      let response: Response;
      try {
        response = await fetchImpl(request.clone());
      } catch (error) {
        const transient = isTransientFetchError(error);
        if (transient) {
          diagnostics.networkFailures += 1;
          diagnostics.finalStatus = null;
        }
        if (
          !transient ||
          retryCount >= maxRetries ||
          request.signal.aborted
        ) {
          diagnostics.exhausted = transient && retryCount >= maxRetries;
          throw error;
        }
        const exponentialDelay = Math.min(
          maxDelayMs,
          baseDelayMs * 2 ** retryCount * (0.5 + random()),
        );
        await sleep(exponentialDelay, request.signal);
        retryCount += 1;
        continue;
      }

      const rateLimited = response.status === 429;
      const transientServerError = response.status >= 500 && response.status <= 599;
      diagnostics.finalStatus = response.status;
      if (rateLimited) diagnostics.rateLimitResponses += 1;
      if (transientServerError) diagnostics.transientServerErrors += 1;

      if ((!rateLimited && !transientServerError) || retryCount >= maxRetries) {
        diagnostics.exhausted = rateLimited || transientServerError;
        return response;
      }

      const exponentialDelay = Math.min(
        maxDelayMs,
        baseDelayMs * 2 ** retryCount * (0.5 + random()),
      );
      const requestedDelay = retryAfterMilliseconds(
        response.headers.get('retry-after'),
        Date.now(),
      );
      if (requestedDelay !== null && requestedDelay > maxDelayMs) {
        diagnostics.exhausted = true;
        return response;
      }

      await response.arrayBuffer();
      await sleep(Math.max(exponentialDelay, requestedDelay ?? 0), request.signal);
      retryCount += 1;
    }
  };
}

export function createGroqRetryDiagnostics(): GroqRetryDiagnostics {
  return {
    retryAttempts: 0,
    networkFailures: 0,
    rateLimitResponses: 0,
    transientServerErrors: 0,
    exhausted: false,
    finalStatus: null,
  };
}
