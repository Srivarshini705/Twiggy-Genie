export const MCP_TOOL_TIMEOUT_MS = 30_000;

export class McpToolTimeoutError extends Error {
  constructor() {
    super(`MCP tool call timed out after ${MCP_TOOL_TIMEOUT_MS / 1000} seconds.`);
    this.name = 'McpToolTimeoutError';
  }
}

export function isMakeItTwoMessage(message: string): boolean {
  return /^(?:please\s+)?make it (?:two|2)[.!]?$/i.test(message.trim());
}

export function makeQuantityTwoInput(dishId: string): {
  dish_id: string;
  quantity: 2;
  mode: 'set';
} {
  return { dish_id: dishId, quantity: 2, mode: 'set' };
}

function isToolErrorResult(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'isError' in result &&
    result.isError === true
  );
}

export async function updateCartAndPreview<TCart, TPreview>(
  updateCart: () => Promise<TCart>,
  createPreview: () => Promise<TPreview>,
): Promise<{
  cartResult: TCart;
  previewResult:
    | { kind: 'created'; result: TPreview }
    | { kind: 'failed'; result: TPreview }
    | null;
}> {
  const cartResult = await updateCart();
  if (isToolErrorResult(cartResult)) {
    return { cartResult, previewResult: null };
  }

  const result = await createPreview();
  return {
    cartResult,
    previewResult: isToolErrorResult(result)
      ? { kind: 'failed', result }
      : { kind: 'created', result },
  };
}

export function failedMcpToolResult(name: string, error: unknown) {
  const timeout = error instanceof McpToolTimeoutError;
  return {
    isError: true,
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        code: timeout ? 'TOOL_TIMEOUT' : 'TOOL_FAILED',
        message: timeout
          ? `${name} timed out after 30 seconds.`
          : `${name} could not be completed.`,
      }),
    }],
  };
}

export async function withMcpToolTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
  timeoutMs = MCP_TOOL_TIMEOUT_MS,
): Promise<T> {
  const timeoutController = new AbortController();
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, timeoutController.signal])
    : timeoutController.signal;
  let timeoutId: ReturnType<typeof setTimeout>;
  let removeAbortListener = () => {};

  const aborted = new Promise<never>((_resolve, reject) => {
    const rejectOnAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error('MCP tool call was cancelled.'),
      );
    };
    if (signal.aborted) {
      rejectOnAbort();
    } else {
      signal.addEventListener('abort', rejectOnAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener('abort', rejectOnAbort);
    }
  });

  const timedOut = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const error = new McpToolTimeoutError();
      timeoutController.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(signal)),
      aborted,
      timedOut,
    ]);
  } finally {
    clearTimeout(timeoutId!);
    removeAbortListener();
  }
}
