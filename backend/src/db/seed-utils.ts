export function parseAllergens(value: string | null | undefined): string[] {
  if (!value || value.trim() === '' || value.trim().toLowerCase() === 'nan') {
    return [];
  }

  return value
    .split(';')
    .map((allergen) => allergen.trim().toLowerCase())
    .filter(Boolean);
}
