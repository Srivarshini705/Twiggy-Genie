import { describe, expect, it } from 'vitest';
import { parseAllergens } from '../src/db/seed-utils.js';

describe('parseAllergens', () => {
  it('splits, trims, and lowercases allergen values', () => {
    expect(parseAllergens(' Dairy ; TREE_NUT; egg ')).toEqual(['dairy', 'tree_nut', 'egg']);
  });

  it.each(['', '   ', 'NaN', ' nan '])('returns an empty array for %j', (value) => {
    expect(parseAllergens(value)).toEqual([]);
  });

  it('drops empty items between delimiters', () => {
    expect(parseAllergens('gluten;; soy;')).toEqual(['gluten', 'soy']);
  });
});
