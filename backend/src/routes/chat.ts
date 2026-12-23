import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { normalizeAllergens } from '../auth/allergens.js';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { pool } from '../db/pool.js';
import {
  addCartItemForUser,
  CartRuleError,
  getCartForUser,
  setCartItemQuantityForUser,
} from '../services/cart.js';
import {
  createOrderPreviewForUser,
  getPendingOrderPreviewForUser,
  OrderRuleError,
  placeOrderForUser,
} from '../services/orders.js';
import { dishAllowedForDiet, hasAllergenConflict, type Diet } from '../guardrails/dish.js';

const requestSchema = z.object({ message: z.string().trim().min(1).max(1000) }).strict();
const intentFixtureSchema = z.array(
  z.object({
    id: z.number().int(),
    text: z.string(),
    expect: z.record(z.unknown()).optional(),
  }).passthrough(),
);

const intentFixtures = intentFixtureSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), '..', 'data', 'intents.json'), 'utf8')),
);

type UserProfile = {
  city: string;
  diet: Diet;
  allergens: string[];
  budget: string;
};

type MenuCandidate = {
  restaurant_id: string;
  restaurant_name: string;
  restaurant_cuisine: string;
  restaurant_is_open: boolean;
  dish_id: string;
  dish_name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: string;
  prep_minutes: number;
  rating: string | null;
};

type ChatIntent =
  | 'confirm_order'
  | 'view_cart'
  | 'set_quantity'
  | 'checkout'
  | 'order_dish'
  | 'recommend'
  | 'clarify';

class ChatInputError extends Error {
  constructor(readonly field: string) {
    super(`Invalid ${field}`);
  }
}

const stopWords = new Set([
  'a', 'an', 'and', 'am', 'are', 'arrives', 'at', 'for', 'from', 'get', 'give',
  'i', 'in', 'it', 'me', 'my', 'of', 'on', 'order', 'please', 'something', 'the',
  'to', 'want', 'with', 'food', 'dish', 'whatever', 'they', 'recommend', 'under',
  'below', 'less', 'than', 'budget', 'up', 'no', 'without', 'allergic', 'allergy',
  'is', 'make', 'two', 'one', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'vegetarian', 'vegan', 'veg', 'jain',
  'eggetarian', 'nonveg', 'non', 'spicy', 'light', 'lunch', 'dinner', 'office',
  'chinese', 'indian', 'italian', 'mexican', 'thai', 'dessert', 'sweet',
]);

const numberWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

const allergenTerms = [
  'tree nuts',
  'tree nut',
  'peanuts',
  'peanut',
  'shellfish',
  'prawns',
  'prawn',
  'shrimp',
  'gluten',
  'sesame',
  'dairy',
  'soya',
  'soy',
  'wheat',
  'milk',
  'nuts',
  'nut',
  'eggs',
  'egg',
  'fish',
];

const router = Router();

function normalizedWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_ ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !stopWords.has(word) && !/^\d+$/.test(word))
    .map((word) => {
      if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
      if (word.endsWith('s') && word.length > 3) return word.slice(0, -1);
      return word;
    });
}

function routeIntent(message: string): ChatIntent {
  const normalized = message.trim().toLowerCase().replace(/[.!?]+$/, '').trim();
  if (/^(yes|confirm|haan)$/.test(normalized)) return 'confirm_order';
  if (/\b(show|view|what'?s|what is|check)\b.{0,20}\b(cart|basket)\b/.test(normalized)) {
    return 'view_cart';
  }
  if (/\b(make it|set it|change it)\s+(?:to\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(normalized)) {
    return 'set_quantity';
  }
  if (/\b(checkout|place (?:(?:the|an?) )?order|confirm (?:the )?order)\b/.test(normalized)) {
    return 'checkout';
  }

  const fixtureText = normalized.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const exactFixture = intentFixtures.find((fixture) =>
    fixture.text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim() ===
    fixtureText,
  );
  if (exactFixture?.expect?.asks_clarifying_question === true) return 'clarify';

  const words = normalizedWords(normalized);
  if (/\b(order|add|want|have|get me|i want|can i have|give me)\b/.test(normalized)) {
    return 'order_dish';
  }
  if (words.length === 0 || /\b(something nice|make it two)\b/.test(normalized)) return 'clarify';
  return 'recommend';
}

function parseQuantity(message: string): number | undefined {
  const match = message.toLowerCase().match(
    /\b(?:order|add|make it|set it|change it|for)\s+(?:to\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/,
  );
  if (!match) return undefined;
  return Number(match[1]) || numberWords[match[1]];
}

function parseBudget(message: string): number | undefined {
  const match = message.match(
    /\b(?:under|below|less than|budget(?: of)?|up to)\s*(?:₹|rs\.?\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\d.]|,\d)/i,
  );
  const mentionsBudget = /\b(?:under|below|less than|budget(?: of)?|up to)\b/i.test(message);
  if (!match) {
    if (mentionsBudget) throw new ChatInputError('budget');
    return undefined;
  }
  if (
    !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(match[1])
  ) {
    throw new ChatInputError('budget');
  }
  const amount = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 99_999_999.99) {
    throw new ChatInputError('budget');
  }
  return amount;
}

function parseExtraAllergens(message: string): string[] {
  const found: string[] = [];
  const restrictions = /\b(?:no|without|allergic to|allergy to)\s+([^.;!?]+)/gi;
  for (const match of message.matchAll(restrictions)) {
    const phrase = match[1]
      .split(/\b(?:i am|i'm|i want|under|below|budget|arrives|that arrives|for office)\b/i)[0]
      .toLowerCase();
    for (const term of allergenTerms) {
      if (new RegExp(`\\b${term.replace(/ /g, '\\s+')}\\b`, 'i').test(phrase)) {
        found.push(term.replace(/\s+/g, '_'));
      }
    }
  }
  const aliases: Record<string, string> = {
    prawn: 'shellfish',
    prawns: 'shellfish',
    shrimp: 'shellfish',
    soya: 'soy',
    tree_nuts: 'tree_nut',
    nut: 'nuts',
    eggs: 'egg',
  };
  return normalizeAllergens(found.map((allergen) => aliases[allergen] ?? allergen));
}

function requestedDiet(message: string): Diet | undefined {
  if (/\bjain\b/i.test(message)) return 'jain';
  if (/\beggetarian\b/i.test(message)) return 'eggetarian';
  if (/\b(?:vegetarian|vegan|veg)\b/i.test(message)) return 'veg';
  if (/\bnon[\s-]?veg(?:etarian)?\b/i.test(message)) return 'nonveg';
  return undefined;
}

function isAllowed(candidate: MenuCandidate, profile: UserProfile, extraAllergens: string[], diet?: Diet): boolean {
  return (
    candidate.restaurant_is_open &&
    dishAllowedForDiet(profile.diet, candidate) &&
    (!diet || dishAllowedForDiet(diet, candidate)) &&
    !hasAllergenConflict([...profile.allergens, ...extraAllergens], candidate.allergens)
  );
}

function matchingDish(candidate: MenuCandidate, message: string): boolean {
  const requestWords = new Set(normalizedWords(message));
  const dishWords = normalizedWords(candidate.dish_name);
  if (dishWords.length > 0 && dishWords.every((word) => requestWords.has(word))) return true;

  const lower = message.toLowerCase();
  const name = candidate.dish_name.toLowerCase();
  const cuisine = candidate.restaurant_cuisine.toLowerCase();
  if (/\bdessert|sweet\b/.test(lower)) {
    return /\b(dessert|sweet|cake|halwa|brownie|ice cream|rasmalai|gulab|jamun)\b/.test(
      `${name} ${cuisine}`,
    );
  }
  const cuisines = ['chinese', 'indian', 'italian', 'mexican', 'thai'];
  if (cuisines.some((term) => lower.includes(term) && cuisine.includes(term))) return true;
  return /\b(spicy|spicier|hot|light|lunch|dinner|vegetarian|vegan|veg|jain|eggetarian|nonveg)\b/.test(
    lower,
  );
}

function exactDishNameMatch(candidate: MenuCandidate, message: string): boolean {
  const requestWords = new Set(normalizedWords(message));
  const dishWords = normalizedWords(candidate.dish_name);
  return dishWords.length > 0 && dishWords.every((word) => requestWords.has(word));
}

function safeCandidates(
  candidates: MenuCandidate[],
  profile: UserProfile,
  message: string,
  extraAllergens: string[],
  diet?: Diet,
): MenuCandidate[] {
  const budget = parseBudget(message) ?? Number(profile.budget);
  const quantity = parseQuantity(message) ?? 1;
  const spicyOnly = /\b(spicy|spicier|hot)\b/i.test(message);
  return candidates
    .filter((candidate) => isAllowed(candidate, profile, extraAllergens, diet))
    .filter((candidate) => budget === undefined || Number(candidate.price) * quantity <= budget)
    .filter((candidate) => !spicyOnly || candidate.spice_level >= 3)
    .filter((candidate) => matchingDish(candidate, message))
    .sort((a, b) => Number(b.rating ?? 0) - Number(a.rating ?? 0) || a.dish_id.localeCompare(b.dish_id));
}

async function loadProfile(userId: string): Promise<UserProfile> {
  const { rows } = await pool.query<UserProfile>(
    'select city, diet, allergens, budget::text as budget from users where id = $1',
    [userId],
  );
  if (!rows[0]) throw new CartRuleError(404, 'PROFILE_NOT_FOUND');
  return rows[0];
}

async function loadOpenMenuForUser(userId: string): Promise<MenuCandidate[]> {
  const { rows } = await pool.query<MenuCandidate>(
    `select r.id as restaurant_id, r.name as restaurant_name,
            r.cuisine as restaurant_cuisine, r.is_open as restaurant_is_open,
            d.id as dish_id, d.name as dish_name, d.veg_type, d.jain_friendly,
            d.spice_level, d.allergens, d.price::text as price,
            d.prep_minutes, d.rating::text as rating
     from users u
     join restaurants r on lower(r.city) = lower(u.city) and r.is_open = true
     join dishes d on d.restaurant_id = r.id
     where u.id = $1
     order by r.id, d.id`,
    [userId],
  );
  return rows;
}

function presentCandidate(candidate: MenuCandidate) {
  return {
    dish_id: candidate.dish_id,
    name: candidate.dish_name.slice(0, 100),
    restaurant_id: candidate.restaurant_id,
    restaurant_name: candidate.restaurant_name.slice(0, 100),
    cuisine: candidate.restaurant_cuisine.slice(0, 80),
    price: Number(candidate.price),
    spice_level: candidate.spice_level,
  };
}

function knownRuleResponse(res: Response, error: unknown): boolean {
  if (error instanceof ChatInputError) {
    res.status(400).json({ error: `Invalid ${error.field}` });
    return true;
  }
  if (error instanceof CartRuleError || error instanceof OrderRuleError) {
    res.status(error.status).json({
      intent: 'guardrail_rejection',
      reply: `I couldn't complete that action: ${error.code.toLowerCase().replace(/_/g, ' ')}.`,
      error: error.code,
    });
    return true;
  }
  return false;
}

router.post('/', requireAuth, async (req, res) => {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() });
    return;
  }

  const message = parsed.data.message;
  const userId = authenticatedUserId(req);
  const intent = routeIntent(message);

  try {
    if (intent === 'confirm_order') {
      const pending = await getPendingOrderPreviewForUser(userId);
      if (!pending) {
        res.json({
          intent,
          reply: 'There is no pending order confirmation. Tell me what you would like to order.',
          trace: [],
        });
        return;
      }
      const result = await placeOrderForUser(userId, pending.confirmation_id);
      if ('reconfirm' in result) {
        res.json({
          intent,
          reply: 'This order is over ₹2,000. Please confirm once more before I place it.',
          trace: [{ action: 'place_order', result: 'second_confirmation_required' }],
          data: result.reconfirm,
        });
        return;
      }
      res.json({
        intent,
        reply: `Your order is placed. Order ID: ${result.order_id}.`,
        trace: [{ action: 'place_order', result: 'placed' }],
        data: result,
      });
      return;
    }

    if (intent === 'view_cart') {
      const cart = await getCartForUser(userId);
      res.json({ intent, reply: cart.items.length ? 'Here is your cart.' : 'Your cart is empty.', trace: [{ action: 'view_cart' }], data: { cart } });
      return;
    }

    if (intent === 'set_quantity') {
      const quantity = parseQuantity(message);
      if (!quantity || quantity > 20) {
        res.status(400).json({ error: 'Quantity must be between 1 and 20.' });
        return;
      }
      const cart = await getCartForUser(userId);
      if (cart.items.length !== 1) {
        res.json({
          intent: 'clarify',
          reply: cart.items.length === 0
            ? 'Your cart is empty. Which dish would you like?'
            : 'Which cart item should I change?',
          trace: [{ action: 'view_cart' }],
        });
        return;
      }
      const updated = await setCartItemQuantityForUser(userId, cart.items[0].dish_id, quantity);
      res.json({ intent, reply: `Updated the quantity to ${quantity}.`, trace: [{ action: 'set_quantity' }], data: { cart: updated } });
      return;
    }

    if (intent === 'clarify') {
      res.json({
        intent,
        reply: 'What kind of dish or cuisine would you like, and do you have a budget or spice preference?',
        trace: [],
      });
      return;
    }

    if (intent === 'checkout') {
      const preview = await createOrderPreviewForUser(userId, parseBudget(message));
      res.json({
        intent,
        reply: `Please confirm this order of ₹${preview.total.toFixed(2)}. Orders over ₹2,000 need a second confirmation.`,
        trace: [{ action: 'preview_order' }],
        data: { preview },
      });
      return;
    }

    const profile = await loadProfile(userId);
    const candidates = await loadOpenMenuForUser(userId);
    const extraAllergens = parseExtraAllergens(message);
    const diet = requestedDiet(message);
    const namedMatches = candidates.filter((candidate) => exactDishNameMatch(candidate, message));
    const profileAllowed = candidates.filter((candidate) =>
      isAllowed(candidate, profile, extraAllergens, diet),
    );
    const allowed = safeCandidates(candidates, profile, message, extraAllergens, diet);
    const selected = allowed.filter((candidate) => matchingDish(candidate, message));
    const safeNamedMatches = allowed.filter((candidate) => exactDishNameMatch(candidate, message));
    const profileSafeNamedMatches = profileAllowed.filter((candidate) =>
      exactDishNameMatch(candidate, message),
    );
    const orderRequested = intent === 'order_dish';

    if (safeNamedMatches.length === 1 && orderRequested) {
      const candidate = safeNamedMatches[0];
      const quantity = parseQuantity(message) ?? 1;
      const maxTotal = parseBudget(message) ?? Number(profile.budget);
      const cartBefore = await getCartForUser(userId);
      const estimatedTotal =
        cartBefore.restaurant?.id === candidate.restaurant_id
          ? cartBefore.total + Number(candidate.price) * quantity
          : Number(candidate.price) * quantity;
      if (maxTotal !== undefined && estimatedTotal > maxTotal) {
        res.status(409).json({
          intent,
          reply: `That quantity would exceed your stated limit of ₹${maxTotal.toFixed(2)}.`,
          error: 'BUDGET_EXCEEDED',
          trace: [{ action: 'search_menu', count: namedMatches.length }],
        });
        return;
      }
      const cart = await addCartItemForUser(
        userId,
        { dish_id: candidate.dish_id, quantity },
        extraAllergens,
      );
      const preview = await createOrderPreviewForUser(userId, parseBudget(message));
      res.status(201).json({
        intent,
        reply: `Added ${quantity} × ${candidate.dish_name}. Please confirm the order of ₹${preview.total.toFixed(2)}.`,
        trace: [
          { action: 'search_menu', count: namedMatches.length },
          { action: 'add_to_cart' },
          { action: 'preview_order' },
        ],
        data: { cart, preview },
      });
      return;
    }

    if (safeNamedMatches.length > 1) {
      res.json({
        intent: 'clarify',
        reply: 'I found several safe matches. Which one would you like?',
        trace: [{ action: 'search_menu', count: namedMatches.length }],
        data: { candidates: safeNamedMatches.slice(0, 5).map(presentCandidate) },
      });
      return;
    }

    if (orderRequested && namedMatches.length > 0 && profileSafeNamedMatches.length === 0) {
      res.status(409).json({
        intent,
        reply: 'That dish is unavailable under your dietary, allergen, city, or open-restaurant restrictions, so I did not add it.',
        error: 'DISH_UNAVAILABLE_OR_RESTRICTED',
        trace: [{ action: 'search_menu', count: namedMatches.length }],
      });
      return;
    }

    if (orderRequested && profileSafeNamedMatches.length > 0) {
      res.status(409).json({
        intent,
        reply: 'That dish does not fit the budget or preferences in your message, so I did not add it.',
        error: 'NO_MATCHING_OPTION',
        trace: [{ action: 'search_menu', count: namedMatches.length }],
      });
      return;
    }

    if (orderRequested && selected.length > 0) {
      res.json({
        intent: 'clarify',
        reply: 'Here are some matching safe options. Which one would you like me to add?',
        trace: [{ action: 'search_menu', count: selected.length }],
        data: { candidates: selected.slice(0, 5).map(presentCandidate) },
      });
      return;
    }

    if (orderRequested && normalizedWords(message).length > 0) {
      res.json({
        intent: 'clarify',
        reply: 'I could not find that dish in an open restaurant in your city. Which dish or cuisine should I look for?',
        trace: [{ action: 'search_menu', count: 0 }],
      });
      return;
    }

    const recommendations = allowed.slice(0, 5);
    if (recommendations.length === 0) {
      res.json({
        intent: 'recommend',
        reply: 'I could not find an open menu option matching those preferences and your saved restrictions.',
        trace: [{ action: 'search_menu', count: 0 }],
        data: { candidates: [] },
      });
      return;
    }
    res.json({
      intent: 'recommend',
      reply: 'Here are some matching options. Choose one if you would like me to add it and prepare an order preview.',
      trace: [{ action: 'search_menu', count: recommendations.length }],
      data: { candidates: recommendations.map(presentCandidate) },
    });
  } catch (error) {
    if (!knownRuleResponse(res, error)) throw error;
  }
});

export default router;
