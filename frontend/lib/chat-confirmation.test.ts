import { describe, expect, it, vi } from 'vitest';
import {
  affirmationIntent,
  callConfirmedOrderIfPreviewMatches,
  CART_REPLACEMENT_PROMPT,
  getPendingCartReplacement,
  isWholeMessageAffirmation,
} from './chat-confirmation';

describe('chat order confirmation gate', () => {
  it('routes yes to cart replacement when the immediately pending action is replacement', () => {
    const messages = [
      {
        role: 'assistant',
        parts: [{
          type: 'dynamic-tool',
          toolName: 'add_to_cart',
          state: 'output-available',
          output: {
            isError: true,
            code: 'DIFFERENT_RESTAURANT',
            replacement_confirmation_required: true,
            retry_input: {
              dish_id: 'dish-1',
              quantity: 2,
              mode: 'set',
            },
          },
        }, {
          type: 'text',
          text: CART_REPLACEMENT_PROMPT,
        }],
      },
      { role: 'user', parts: [{ type: 'text', text: 'yes' }] },
    ];
    const replacement = getPendingCartReplacement(messages, 1);

    expect(replacement).toEqual({
      dish_id: 'dish-1',
      quantity: 2,
      mode: 'set',
    });
    expect(affirmationIntent('yes', replacement !== null)).toBe('replace_cart');
    expect(affirmationIntent('yes', false)).toBe('place_order');
  });

  it('keeps a repeated replacement question pending, but clears it after a different response', () => {
    const marker = {
      type: 'tool-add_to_cart',
      state: 'output-available',
      output: {
        code: 'DIFFERENT_RESTAURANT',
        replacement_confirmation_required: true,
        retry_input: { dish_id: 'dish-1', quantity: 1, mode: 'add' },
      },
    };
    const repeatedQuestion = [
      { role: 'assistant', parts: [marker, { type: 'text', text: CART_REPLACEMENT_PROMPT }] },
      { role: 'user', parts: [{ type: 'text', text: 'what does replace mean?' }] },
      { role: 'assistant', parts: [{ type: 'text', text: CART_REPLACEMENT_PROMPT }] },
      { role: 'user', parts: [{ type: 'text', text: 'yes' }] },
    ];
    const cancelled = [
      { role: 'assistant', parts: [marker, { type: 'text', text: CART_REPLACEMENT_PROMPT }] },
      { role: 'user', parts: [{ type: 'text', text: 'no' }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'Okay, I will keep your cart.' }] },
      { role: 'user', parts: [{ type: 'text', text: 'yes' }] },
    ];

    expect(getPendingCartReplacement(repeatedQuestion, 3)).toEqual({
      dish_id: 'dish-1',
      quantity: 1,
      mode: 'add',
    });
    expect(getPendingCartReplacement(cancelled, 3)).toBeNull();
  });

  it.each(['yes', ' YES ', 'confirm', 'Haan'])(
    'accepts a whole-message affirmation: %s',
    (message) => {
      expect(isWholeMessageAffirmation(message)).toBe(true);
    },
  );

  it.each(['yes but make it two', 'confirm the cart', 'haan, please'])(
    'does not accept an affirmation with additional text: %s',
    (message) => {
      expect(isWholeMessageAffirmation(message)).toBe(false);
    },
  );

  it('does not place an order when the shown confirmation is missing or stale', async () => {
    const placeOrder = vi.fn().mockResolvedValue({ order_id: 'order-1' });
    const getPendingPreview = vi.fn().mockResolvedValue({
      confirmation_id: 'current-preview',
    });

    await expect(
      callConfirmedOrderIfPreviewMatches(undefined, getPendingPreview, placeOrder),
    ).resolves.toEqual({ kind: 'missing_confirmation' });
    await expect(
      callConfirmedOrderIfPreviewMatches('shown-preview', getPendingPreview, placeOrder),
    ).resolves.toEqual({ kind: 'preview_mismatch' });

    expect(getPendingPreview).toHaveBeenCalledOnce();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('calls place_order only with the current preview id', async () => {
    const placeOrder = vi.fn().mockResolvedValue({ order_id: 'order-1' });

    await expect(
      callConfirmedOrderIfPreviewMatches(
        'preview-2',
        async () => ({ confirmation_id: 'preview-2' }),
        placeOrder,
      ),
    ).resolves.toEqual({ kind: 'called', result: { order_id: 'order-1' } });

    expect(placeOrder).toHaveBeenCalledExactlyOnceWith('preview-2');
  });
});
