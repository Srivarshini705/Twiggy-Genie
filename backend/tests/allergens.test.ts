import { describe, expect, it } from 'vitest';
import { normalizeAllergens } from '../src/auth/allergens.js';

describe('allergen aliases', () => {
  it.each(['tree nut', 'tree nuts'])('normalizes %j to the tree nut allergen', (allergen) => {
    expect(normalizeAllergens([allergen])).toEqual(['tree_nut']);
  });
});
