import { normalizeAllergens } from '../auth/allergens.js';
import { pool } from '../db/pool.js';
import { dishAllowedForDiet, hasAllergenConflict, type Diet } from '../guardrails/dish.js';
import { travelMinutes } from './eta.js';

export type RestaurantSearchFilters = {
  query?: string;
  cuisine?: string;
  isOpen?: boolean;
  vegOnly?: boolean;
  jainFriendlyOnly?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  maxSpice?: number;
  minSpice?: number;
  excludeAllergens?: string[];
  limit?: number;
};

type SearchRow = {
  diet: Diet;
  user_allergens: string[];
  user_lat: number | null;
  user_lng: number | null;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  cuisine: string;
  rating: string | null;
  is_open: boolean;
  price_band: string | null;
  open_hours: string | null;
  restaurant_lat: number;
  restaurant_lng: number;
  dish_id: string | null;
  dish_name: string | null;
  veg_type: 'veg' | 'egg' | 'nonveg' | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: string | null;
  prep_minutes: number | null;
  dish_rating: string | null;
};

type RestaurantDish = {
  id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number | null;
};

const ignoredSearchTerms = new Set([
  'a', 'an', 'and', 'any', 'at', 'for', 'food', 'get', 'give', 'i', 'in',
  'light', 'lunch', 'dinner', 'breakfast', 'meal', 'me', 'my', 'of', 'order',
  'please', 'some', 'something', 'the', 'to', 'under', 'want', 'with',
]);
const dessertTerms = [
  'rasmalai', 'gulab jamun', 'kheer', 'ice cream', 'brownie', 'cake', 'halwa', 'payasam',
];

function singularizeSearchTerm(term: string): string {
  if (term.length > 4 && term.endsWith('ies')) return `${term.slice(0, -3)}y`;
  if (term.length > 3 && term.endsWith('s') && !term.endsWith('ss')) return term.slice(0, -1);
  return term;
}

function searchTerms(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bjain\b/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((term) => term && !ignoredSearchTerms.has(term) && !/^\d+$/.test(term))
    .map(singularizeSearchTerm);
}

function differsByAtMostOneCharacter(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let leftIndex = 0;
  let rightIndex = 0;
  let differences = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    differences += 1;
    if (differences > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  if (leftIndex < left.length || rightIndex < right.length) differences += 1;
  return differences <= 1;
}

function termMatches(candidate: string, term: string): boolean {
  if (term === 'dessert' || term === 'sweet') {
    return dessertTerms.some((dessert) =>
      candidate.includes(dessert),
    );
  }
  return candidate.split(' ').some((word) =>
    word === term ||
    (term.length >= 6 && word.length >= 6 && differsByAtMostOneCharacter(word, term)),
  );
}

function matchesSearchTerms(value: string, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const candidate = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return terms.every((term) => termMatches(candidate, term));
}

function etaMinutes(
  latitude: number,
  longitude: number,
  restaurantLatitude: number,
  restaurantLongitude: number,
  prepMinutes: number,
): number {
  return Math.max(
    1,
    prepMinutes + travelMinutes(latitude, longitude, restaurantLatitude, restaurantLongitude),
  );
}

export async function searchRestaurantsForUser(
  userId: string,
  filters: RestaurantSearchFilters = {},
) {
  const { rows } = await pool.query<SearchRow>(
    `select
       u.diet, u.allergens as user_allergens, u.lat as user_lat, u.lng as user_lng,
       r.id as restaurant_id, r.name as restaurant_name, r.city, r.cuisine,
       r.rating::text as rating, r.is_open, r.price_band, r.open_hours,
       r.lat as restaurant_lat, r.lng as restaurant_lng,
       d.id as dish_id, d.name as dish_name, d.veg_type, d.jain_friendly,
       d.spice_level, d.allergens, d.price::text as price, d.prep_minutes,
       d.rating::text as dish_rating
     from users u
     join restaurants r on lower(r.city) = lower(u.city)
     left join dishes d on d.restaurant_id = r.id
     where u.id = $1
     order by r.id, d.id`,
    [userId],
  );

  const restaurants = new Map<string, {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number | null;
    is_open: boolean;
    price_band: string | null;
    open_hours: string | null;
    lat: number;
    lng: number;
    dishes: RestaurantDish[];
  }>();
  const first = rows[0];
  if (!first) return [];

  for (const row of rows) {
    if (!restaurants.has(row.restaurant_id)) {
      restaurants.set(row.restaurant_id, {
        id: row.restaurant_id,
        name: row.restaurant_name,
        city: row.city,
        cuisine: row.cuisine,
        rating: row.rating === null ? null : Number(row.rating),
        is_open: row.is_open,
        price_band: row.price_band,
        open_hours: row.open_hours,
        lat: row.restaurant_lat,
        lng: row.restaurant_lng,
        dishes: [],
      });
    }

    if (
      row.dish_id === null ||
      row.dish_name === null ||
      row.veg_type === null ||
      row.spice_level === null ||
      row.allergens === null ||
      row.price === null ||
      row.prep_minutes === null
    ) {
      continue;
    }

    const dish: RestaurantDish = {
      id: row.dish_id,
      name: row.dish_name,
      veg_type: row.veg_type,
      spice_level: row.spice_level,
      allergens: normalizeAllergens(row.allergens),
      price: Number(row.price),
      prep_minutes: row.prep_minutes,
      rating: row.dish_rating === null ? null : Number(row.dish_rating),
    };
    const restrictions = [...first.user_allergens, ...(filters.excludeAllergens ?? [])];
    if (!dishAllowedForDiet(first.diet, {
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly ?? false,
    })) continue;
    if (filters.jainFriendlyOnly && (row.veg_type !== 'veg' || !row.jain_friendly)) continue;
    if (hasAllergenConflict(restrictions, row.allergens)) continue;
    if (filters.vegOnly && row.veg_type !== 'veg') continue;
    if (filters.maxPrice !== undefined && dish.price > filters.maxPrice) continue;
    if (filters.minSpice !== undefined && dish.spice_level < filters.minSpice) continue;
    if (filters.maxSpice !== undefined && dish.spice_level > filters.maxSpice) continue;
    restaurants.get(row.restaurant_id)?.dishes.push(dish);
  }

  const cityCoordinates = [...restaurants.values()];
  const centroidLatitude =
    cityCoordinates.reduce((sum, restaurant) => sum + restaurant.lat, 0) / cityCoordinates.length;
  const centroidLongitude =
    cityCoordinates.reduce((sum, restaurant) => sum + restaurant.lng, 0) / cityCoordinates.length;
  const coordinates = first.user_lat === null || first.user_lng === null
    ? { latitude: centroidLatitude, longitude: centroidLongitude }
    : { latitude: first.user_lat, longitude: first.user_lng };
  const query = searchTerms(filters.query);
  const cuisineTerms = searchTerms(filters.cuisine);
  const result = [...restaurants.values()]
    .map((restaurant) => {
      const restaurantMatchesQuery =
        matchesSearchTerms(restaurant.name, query) ||
        matchesSearchTerms(restaurant.cuisine, query);
      const dishes = restaurant.dishes.filter(
        (dish) =>
          query.length === 0 ||
          restaurantMatchesQuery ||
          matchesSearchTerms(dish.name, query),
      );
      const eta = dishes.length
        ? Math.min(...dishes.map((dish) =>
            etaMinutes(
              coordinates.latitude,
              coordinates.longitude,
              restaurant.lat,
              restaurant.lng,
              dish.prep_minutes,
            ),
          ))
        : null;
      return { restaurant, dishes, restaurantMatchesQuery, eta };
    })
    .filter(({ restaurant, dishes, restaurantMatchesQuery, eta }) =>
      (filters.isOpen === undefined ? true : restaurant.is_open === filters.isOpen) &&
      (cuisineTerms.length === 0 || matchesSearchTerms(restaurant.cuisine, cuisineTerms)) &&
      (filters.minRating === undefined ||
        (restaurant.rating !== null && restaurant.rating >= filters.minRating)) &&
      (restaurantMatchesQuery || dishes.length > 0) &&
      (filters.maxEtaMinutes === undefined ||
        (eta !== null && eta <= filters.maxEtaMinutes)),
    )
    .sort((left, right) => left.restaurant.id.localeCompare(right.restaurant.id))
    .slice(0, filters.limit ?? 20)
    .map(({ restaurant, dishes, eta }) => ({
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      open_hours: restaurant.open_hours,
      eta_minutes: eta,
      matching_dishes: dishes.map((dish) => ({
        id: dish.id,
        name: dish.name,
        price: dish.price,
        rating: dish.rating,
        spice_level: dish.spice_level,
        prep_minutes: dish.prep_minutes,
      })),
    }));

  return result;
}

type MenuRow = {
  user_diet: Diet;
  user_allergens: string[];
  restaurant_id: string;
  restaurant_name: string;
  restaurant_cuisine: string;
  restaurant_is_open: boolean;
  dish_id: string | null;
  dish_name: string | null;
  veg_type: 'veg' | 'egg' | 'nonveg' | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: string | null;
  prep_minutes: number | null;
  rating: string | null;
};

export async function getMenuForUser(
  userId: string,
  restaurantId: string,
  filters: { maxPrice?: number; maxSpice?: number; excludeAllergens?: string[] } = {},
) {
  const { rows } = await pool.query<MenuRow>(
    `select
       u.diet as user_diet,
       u.allergens as user_allergens,
       r.id as restaurant_id,
       r.name as restaurant_name,
       r.cuisine as restaurant_cuisine,
       r.is_open as restaurant_is_open,
       d.id as dish_id,
       d.name as dish_name,
       d.veg_type,
       d.jain_friendly,
       d.spice_level,
       d.allergens,
       d.price::text as price,
       d.prep_minutes,
       d.rating::text as rating
     from users u
     join restaurants r on lower(r.city) = lower(u.city)
     left join dishes d on d.restaurant_id = r.id
     where u.id = $1 and r.id = $2
     order by d.id`,
    [userId, restaurantId],
  );
  if (!rows.length) return null;

  const first = rows[0];
  const menu = rows.filter((row) => row.dish_id !== null);
  const visibleDishes = menu
    .filter((row): row is MenuRow & {
      dish_id: string;
      dish_name: string;
      veg_type: 'veg' | 'egg' | 'nonveg';
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      price: string;
      prep_minutes: number;
    } => {
      if (
        row.veg_type === null ||
        row.jain_friendly === null ||
        row.spice_level === null ||
        row.allergens === null ||
        row.price === null ||
        row.dish_id === null ||
        row.dish_name === null ||
        row.prep_minutes === null
      ) return false;
      return (
        dishAllowedForDiet(first.user_diet, {
          veg_type: row.veg_type,
          jain_friendly: row.jain_friendly,
        }) &&
        !hasAllergenConflict(
          [...first.user_allergens, ...(filters.excludeAllergens ?? [])],
          row.allergens,
        ) &&
        (filters.maxPrice === undefined || Number(row.price) <= filters.maxPrice) &&
        (filters.maxSpice === undefined || row.spice_level <= filters.maxSpice)
      );
    })
    .map((row) => ({
      id: row.dish_id,
      name: row.dish_name,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly,
      spice_level: row.spice_level,
      allergens: normalizeAllergens(row.allergens ?? []),
      price: Number(row.price),
      prep_minutes: row.prep_minutes,
      rating: row.rating === null ? null : Number(row.rating),
    }));

  return {
    restaurant: {
      id: first.restaurant_id,
      name: first.restaurant_name,
      cuisine: first.restaurant_cuisine,
      is_open: first.restaurant_is_open,
    },
    dishes: visibleDishes,
    hidden_count: menu.length - visibleDishes.length,
  };
}
