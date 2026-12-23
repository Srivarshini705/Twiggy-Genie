export type RecentCartItem = {
  dish_id: string;
  name: string;
};

export type CurrentCartItem = RecentCartItem & {
  quantity: number;
};

export type CartReference =
  | { kind: 'item'; item: CurrentCartItem }
  | { kind: 'ambiguous' }
  | { kind: 'empty' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recentItem(value: unknown): RecentCartItem | null {
  if (
    !isRecord(value) ||
    typeof value.dish_id !== 'string' ||
    typeof value.name !== 'string'
  ) {
    return null;
  }
  return { dish_id: value.dish_id, name: value.name };
}

function toolName(part: Record<string, unknown>): string | null {
  if (part.type === 'dynamic-tool') {
    return typeof part.toolName === 'string' ? part.toolName : null;
  }
  return typeof part.type === 'string' && part.type.startsWith('tool-')
    ? part.type.slice('tool-'.length)
    : null;
}

export function getMostRecentCartItem(messages: readonly unknown[]): RecentCartItem | null {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.parts)) {
      continue;
    }

    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex];
      if (!isRecord(part) || toolName(part) !== 'add_to_cart') continue;
      if (part.state !== 'output-available') continue;
      if (!isRecord(part.output) || part.output.isError === true) continue;

      if ('recent_cart_item' in part.output) {
        return part.output.recent_cart_item === null
          ? null
          : recentItem(part.output.recent_cart_item);
      }

      const input = isRecord(part.input) ? part.input : null;
      const dishId = typeof input?.dish_id === 'string' ? input.dish_id : null;
      const cartResult = isRecord(part.output.cart_result)
        ? part.output.cart_result
        : part.output;
      const structuredContent = isRecord(cartResult.structuredContent)
        ? cartResult.structuredContent
        : null;
      const cart = structuredContent && isRecord(structuredContent.cart)
        ? structuredContent.cart
        : null;
      const items = cart && Array.isArray(cart.items) ? cart.items : [];
      const item = items.find((value) => isRecord(value) && value.dish_id === dishId);
      const fallback = recentItem(item);
      if (fallback) return fallback;
    }
  }
  return null;
}

export function cartItemsFromToolResult(result: unknown): CurrentCartItem[] | null {
  if (!isRecord(result) || result.isError === true) return null;
  const structuredContent = isRecord(result.structuredContent)
    ? result.structuredContent
    : null;
  const cart = structuredContent && isRecord(structuredContent.cart)
    ? structuredContent.cart
    : null;
  if (!cart || !Array.isArray(cart.items)) return null;

  return cart.items.flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.dish_id !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.quantity !== 'number'
    ) {
      return [];
    }
    return [{
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
    }];
  });
}

export function resolveCartReference(
  recent: RecentCartItem | null,
  cartItems: readonly CurrentCartItem[],
): CartReference {
  if (cartItems.length === 0) return { kind: 'empty' };
  const recentMatch = recent && cartItems.find((item) => item.dish_id === recent.dish_id);
  if (recentMatch) return { kind: 'item', item: recentMatch };
  if (cartItems.length === 1) return { kind: 'item', item: cartItems[0] };
  return { kind: 'ambiguous' };
}

export function hasVagueCartReference(message: string): boolean {
  return (
    /\b(?:make|set|change|update|increase|decrease|reduce|remove|delete|replace|swap)\b/i.test(message) &&
    /\b(?:it|that|this|same)\b/i.test(message)
  );
}

export function isCartOverBudget(total: number, budget: number): boolean {
  return total > budget;
}
