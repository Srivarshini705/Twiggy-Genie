export function isWholeMessageAffirmation(message: string): boolean {
  return /^(yes|confirm|haan)$/i.test(message.trim());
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
