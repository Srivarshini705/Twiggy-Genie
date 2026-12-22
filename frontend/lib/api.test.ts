import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeOrder } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('frontend API client', () => {
  it('surfaces a second confirmation response instead of placing twice', async () => {
    const response = {
      error: 'RECONFIRM_REQUIRED',
      confirmation_id: '44444444-4444-4444-8444-444444444444',
      expires_at: new Date().toISOString(),
      restaurant_id: 'R001',
      address: 'Example address',
      items: [{ dish_id: 'D001', name: 'Meal', unit_price: 2500, quantity: 1 }],
      total: 2500,
      max_total: 3000,
      eta_minutes: 30,
      eta_is_approximate: false,
      requires_reconfirmation: false,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(response), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const result = await placeOrder('33333333-3333-4333-8333-333333333333');

    expect(result.kind).toBe('reconfirm');
    if (result.kind === 'reconfirm') {
      expect(result.preview.confirmation_id).toBe(response.confirmation_id);
      expect(result.preview.total).toBe(2500);
    }
    expect(fetch).toHaveBeenCalledOnce();
  });
});
