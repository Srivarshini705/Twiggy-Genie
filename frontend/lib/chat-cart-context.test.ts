import { describe, expect, it } from 'vitest';
import {
  cartItemsFromToolResult,
  getMostRecentCartItem,
  hasVagueCartReference,
  isCartOverBudget,
  resolveCartReference,
} from './chat-cart-context';

describe('chat cart reference context', () => {
  it('remembers the last changed dish from the prior add-to-cart result', () => {
    expect(getMostRecentCartItem([
      {
        role: 'assistant',
        parts: [{
          type: 'tool-add_to_cart',
          state: 'output-available',
          output: {
            recent_cart_item: { dish_id: 'dish-dosa', name: 'Masala dosa' },
          },
        }],
      },
    ])).toEqual({ dish_id: 'dish-dosa', name: 'Masala dosa' });
  });

  it('does not fall back to an older item after the latest cart change cleared the reference', () => {
    expect(getMostRecentCartItem([
      {
        role: 'assistant',
        parts: [{
          type: 'tool-add_to_cart',
          state: 'output-available',
          output: {
            recent_cart_item: { dish_id: 'dish-dosa', name: 'Masala dosa' },
          },
        }],
      },
      {
        role: 'assistant',
        parts: [{
          type: 'dynamic-tool',
          toolName: 'add_to_cart',
          state: 'output-available',
          output: { recent_cart_item: null },
        }],
      },
    ])).toBeNull();
  });

  it('uses the verified cart item, but asks when several items have no recent target', () => {
    const cartResult = {
      structuredContent: {
        cart: {
          items: [
            { dish_id: 'dish-dosa', name: 'Masala dosa', quantity: 10 },
            { dish_id: 'dish-idli', name: 'Idli', quantity: 2 },
          ],
        },
      },
    };
    const items = cartItemsFromToolResult(cartResult);

    expect(items).toEqual([
      { dish_id: 'dish-dosa', name: 'Masala dosa', quantity: 10 },
      { dish_id: 'dish-idli', name: 'Idli', quantity: 2 },
    ]);
    expect(resolveCartReference(
      { dish_id: 'dish-dosa', name: 'old/untrusted name' },
      items ?? [],
    )).toEqual({ kind: 'item', item: items?.[0] });
    expect(resolveCartReference(null, items ?? [])).toEqual({ kind: 'ambiguous' });
  });

  it('recognizes vague references that need a cart target', () => {
    expect(hasVagueCartReference('make it two')).toBe(true);
    expect(hasVagueCartReference('set that to one')).toBe(true);
    expect(hasVagueCartReference('what is it called?')).toBe(false);
    expect(hasVagueCartReference('add two masala dosas')).toBe(false);
  });

  it('flags totals above, but not equal to, the saved budget', () => {
    expect(isCartOverBudget(500, 500)).toBe(false);
    expect(isCartOverBudget(500.01, 500)).toBe(true);
  });
});
