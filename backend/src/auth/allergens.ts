const allergenAliases: Record<string, string[]> = {
  peanuts: ['peanut'],
  milk: ['dairy'],
  nuts: ['peanut', 'tree_nut'],
  'tree nut': ['tree_nut'],
  'tree nuts': ['tree_nut'],
};

export function normalizeAllergens(allergens: string[]): string[] {
  return [
    ...new Set(
      allergens.flatMap((allergen) => {
        const normalized = allergen.trim().toLowerCase();
        return allergenAliases[normalized] ?? [normalized];
      }),
    ),
  ].sort();
}
