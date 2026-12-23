export const CART_REPLACEMENT_PROMPT =
  'Your cart has items from another restaurant. Replace it?';

export type CartReplacementInput = {
  dish_id: string;
  quantity: number;
  mode: 'add' | 'set';
  exclude_allergens?: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cartReplacementInput(value: unknown): CartReplacementInput | null {
  if (
    !isRecord(value) ||
    typeof value.dish_id !== 'string' ||
    value.dish_id.length === 0 ||
    value.dish_id.length > 100 ||
    typeof value.quantity !== 'number' ||
    !Number.isInteger(value.quantity) ||
    value.quantity < 0 ||
    value.quantity > 20 ||
    (value.mode !== 'add' && value.mode !== 'set')
  ) {
    return null;
  }

  if (
    value.exclude_allergens !== undefined &&
    (!Array.isArray(value.exclude_allergens) ||
      !value.exclude_allergens.every((item) => typeof item === 'string'))
  ) {
    return null;
  }

  return {
    dish_id: value.dish_id,
    quantity: value.quantity,
    mode: value.mode,
    ...(Array.isArray(value.exclude_allergens)
      ? { exclude_allergens: value.exclude_allergens }
      : {}),
  };
}

export function getPendingCartReplacement(
  messages: readonly unknown[],
  latestUserMessageIndex: number,
): CartReplacementInput | null {
  if (latestUserMessageIndex < 1 || latestUserMessageIndex > messages.length) return null;

  let latestAssistantIndex = -1;
  for (let index = latestUserMessageIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isRecord(message) && message.role === 'assistant') {
      latestAssistantIndex = index;
      break;
    }
  }
  if (latestAssistantIndex < 0) return null;

  const latestAssistant = messages[latestAssistantIndex];
  if (!isRecord(latestAssistant) || !Array.isArray(latestAssistant.parts)) return null;

  const latestAssistantText = latestAssistant.parts
    .filter((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
    .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .join('');
  const hasReplacementPrompt = latestAssistantText.includes(CART_REPLACEMENT_PROMPT);

  for (let messageIndex = latestAssistantIndex; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.parts)) {
      continue;
    }
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex];
      if (
        !isRecord(part) ||
        (part.type !== 'dynamic-tool' && part.type !== 'tool-add_to_cart') ||
        (part.type === 'dynamic-tool' && part.toolName !== 'add_to_cart')
      ) {
        continue;
      }

      if (messageIndex !== latestAssistantIndex && !hasReplacementPrompt) return null;
      if (part.state !== 'output-available') return null;
      if (
        !isRecord(part.output) ||
        part.output.replacement_confirmation_required !== true ||
        part.output.code !== 'DIFFERENT_RESTAURANT'
      ) {
        return null;
      }
      return cartReplacementInput(part.output.retry_input);
    }
  }
  return null;
}

export function isWholeMessageAffirmation(message: string): boolean {
  return /^(yes|confirm|haan)$/i.test(message.trim());
}

export function affirmationIntent(
  message: string,
  hasPendingCartReplacement: boolean,
): 'replace_cart' | 'place_order' | null {
  if (!isWholeMessageAffirmation(message)) return null;
  return hasPendingCartReplacement ? 'replace_cart' : 'place_order';
}

export function isWholeMessageNegation(message: string): boolean {
  return /^(no|nope|nah|no thanks|no thank you|not now|cancel)$/i.test(message.trim());
}

export async function callConfirmedOrderIfPreviewMatches<T>(
  presentedConfirmationId: string | undefined,
  getPendingPreview: () => Promise<{ confirmation_id: string } | null>,
  placeOrder: (confirmationId: string) => Promise<T>,
): Promise<
  | { kind: 'missing_confirmation' }
  | { kind: 'preview_mismatch' }
  | { kind: 'called'; result: T }
> {
  if (!presentedConfirmationId) return { kind: 'missing_confirmation' };

  const pendingPreview = await getPendingPreview();
  if (!pendingPreview || pendingPreview.confirmation_id !== presentedConfirmationId) {
    return { kind: 'preview_mismatch' };
  }

  return {
    kind: 'called',
    result: await placeOrder(presentedConfirmationId),
  };
}
