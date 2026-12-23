import { describe, expect, it, vi } from 'vitest';
import {
  isMakeItTwoMessage,
  failedMcpToolResult,
  makeQuantityTwoInput,
  McpToolTimeoutError,
  updateCartAndPreview,
  withMcpToolTimeout,
} from './chat-tools';
import { callConfirmedOrderIfPreviewMatches } from './chat-confirmation';

describe('chat MCP tool safeguards', () => {
  it('recognizes a standalone make-it-two edit only', () => {
    expect(isMakeItTwoMessage('make it two')).toBe(true);
    expect(isMakeItTwoMessage('Please make it 2.')).toBe(true);
    expect(isMakeItTwoMessage('make it two but less spicy')).toBe(false);
  });

  it('builds a set-quantity request rather than an additive request', () => {
    expect(makeQuantityTwoInput('D001')).toEqual({
      dish_id: 'D001',
      quantity: 2,
      mode: 'set',
    });
  });

  it('creates a current preview after changing quantity so a subsequent yes can place that order', async () => {
    const calls: string[] = [];
    const previewId = 'preview-1';
    const cartResult = { structuredContent: { cart: { items: [{ quantity: 1 }] } } };
    const previewResult = {
      structuredContent: { confirmation_id: previewId, total: 240 },
    };
    const setQuantity = vi.fn(async (input: { quantity: number; mode: 'set' }) => {
      expect(input).toEqual({ quantity: 1, mode: 'set' });
      calls.push('change quantity');
      return cartResult;
    });
    const update = await updateCartAndPreview(
      () => setQuantity({ quantity: 1, mode: 'set' }),
      async () => {
        calls.push('preview_order');
        return previewResult;
      },
    );
    const pendingPreview = update.previewResult?.kind === 'created'
      ? { confirmation_id: update.previewResult.result.structuredContent.confirmation_id }
      : null;
    const placeOrder = vi.fn(async () => {
      calls.push('place_order');
      return { order_id: 'order-1' };
    });

    await expect(
      callConfirmedOrderIfPreviewMatches(
        'preview-1',
        async () => {
          calls.push('read pending preview');
          return pendingPreview;
        },
        placeOrder,
      ),
    ).resolves.toEqual({ kind: 'called', result: { order_id: 'order-1' } });
    expect(calls).toEqual([
      'change quantity',
      'preview_order',
      'read pending preview',
      'place_order',
    ]);
    expect(setQuantity).toHaveBeenCalledExactlyOnceWith({ quantity: 1, mode: 'set' });
  });

  it('does not expose a preview or allow confirmation when the cart is over budget', async () => {
    const placeOrder = vi.fn();
    const previewFailure = {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({
        code: 'BUDGET_EXCEEDED',
        message: 'The cart total exceeds the allowed budget.',
      }) }],
    };
    const update = await updateCartAndPreview(
      async () => ({ structuredContent: { cart: { items: [{ quantity: 1 }] } } }),
      async () => previewFailure,
    );
    const pendingPreview = update.previewResult?.kind === 'created'
      ? { confirmation_id: 'unexpected-preview' }
      : null;

    expect(update.previewResult).toEqual({ kind: 'failed', result: previewFailure });
    expect(pendingPreview).toBeNull();
    await expect(
      callConfirmedOrderIfPreviewMatches(
        pendingPreview?.confirmation_id,
        async () => pendingPreview,
        placeOrder,
      ),
    ).resolves.toEqual({ kind: 'missing_confirmation' });
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('aborts and rejects a tool call when its deadline expires', async () => {
    let receivedSignal: AbortSignal | undefined;
    const neverResolves = vi.fn(
      (signal: AbortSignal) =>
        new Promise<never>((_resolve) => {
          receivedSignal = signal;
        }),
    );

    await expect(withMcpToolTimeout(neverResolves, undefined, 5)).rejects.toBeInstanceOf(
      McpToolTimeoutError,
    );
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('converts a tool timeout into an explicit MCP error result', () => {
    const result = failedMcpToolResult('add_to_cart', new McpToolTimeoutError());
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      code: 'TOOL_TIMEOUT',
      message: 'add_to_cart timed out after 30 seconds.',
    });
  });
});
