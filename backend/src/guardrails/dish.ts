import { normalizeAllergens } from '../auth/allergens.js';

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type DishDiet = { veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean };

export function dishAllowedForDiet(diet: Diet, dish: DishDiet): boolean {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
  }
}

export function hasAllergenConflict(profileAllergens: string[], dishAllergens: string[]): boolean {
  const restricted = new Set(normalizeAllergens(profileAllergens));
  return normalizeAllergens(dishAllergens).some((allergen) => restricted.has(allergen));
}
