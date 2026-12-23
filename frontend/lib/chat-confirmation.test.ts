import { describe, expect, it, vi } from 'vitest';
import {
  callConfirmedOrderIfPreviewMatches,
  isWholeMessageAffirmation,
} from './chat-confirmation';

describe('chat order confirmation gate', () => {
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
