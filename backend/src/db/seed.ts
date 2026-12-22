import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import type { PoolClient } from 'pg';
import { parseAllergens } from './seed-utils.js';
import { pool } from './pool.js';

type CsvRow = Record<string, string>;
type DbValue = string | number | boolean | string[] | null;
type UpsertRow = Record<string, DbValue>;

const dataDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../../../data');

function readCsv(filename: string): CsvRow[] {
  const contents = readFileSync(resolve(dataDirectory, filename), 'utf8');
  return parse(contents, { columns: true, skip_empty_lines: true, bom: true }) as CsvRow[];
}

function requiredText(row: CsvRow, field: string): string {
  const value = row[field];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required CSV field: ${field}`);
  }
  return value;
}

function numberValue(row: CsvRow, field: string, integer = false): number {
  const value = Number(requiredText(row, field));
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) {
    throw new Error(`Invalid numeric CSV field: ${field}`);
  }
  return value;
}

function nullableNumber(row: CsvRow, field: string): number | null {
  return row[field]?.trim() ? numberValue(row, field) : null;
}

function booleanValue(row: CsvRow, field: string): boolean {
  const value = requiredText(row, field).toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid boolean CSV field: ${field}`);
}

function restaurantRows(rows: CsvRow[]): UpsertRow[] {
  return rows.map((row) => ({
    id: requiredText(row, 'id'),
    name: requiredText(row, 'name'),
    city: requiredText(row, 'city'),
    cuisine: requiredText(row, 'cuisine'),
    description: row.description ?? '',
    lat: numberValue(row, 'lat'),
    lng: numberValue(row, 'lng'),
    rating: nullableNumber(row, 'rating'),
    open_hours: row.open_hours || null,
    is_open: booleanValue(row, 'is_open'),
    price_band: row.price_band || null,
  }));
}

function dishRows(rows: CsvRow[]): UpsertRow[] {
  return rows.map((row) => {
    const vegType = requiredText(row, 'veg_type');
    if (!['veg', 'egg', 'nonveg'].includes(vegType)) {
      throw new Error(`Invalid veg_type: ${vegType}`);
    }

    return {
      id: requiredText(row, 'id'),
      restaurant_id: requiredText(row, 'restaurant_id'),
      name: requiredText(row, 'name'),
      veg_type: vegType,
      jain_friendly: booleanValue(row, 'jain_friendly'),
      spice_level: numberValue(row, 'spice_level', true),
      allergens: parseAllergens(row.allergens),
      price: numberValue(row, 'price'),
      prep_minutes: numberValue(row, 'prep_minutes', true),
      rating: nullableNumber(row, 'rating'),
    };
  });
}

async function batchUpsert(
  client: PoolClient,
  table: 'restaurants' | 'dishes',
  columns: string[],
  rows: UpsertRow[],
): Promise<void> {
  const batchSize = 250;
  const updateColumns = columns.filter((column) => column !== 'id');

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const values: DbValue[] = [];
    const placeholders = batch.map((row, rowIndex) => {
      const rowPlaceholders = columns.map((column, columnIndex) => {
        values.push(row[column]);
        return `$${rowIndex * columns.length + columnIndex + 1}`;
      });
      return `(${rowPlaceholders.join(', ')})`;
    });

    const updates = updateColumns
      .map((column) => `${column} = EXCLUDED.${column}`)
      .join(', ');

    await client.query(
      `insert into ${table} (${columns.join(', ')}) values ${placeholders.join(', ')} ` +
        `on conflict (id) do update set ${updates}`,
      values,
    );
  }
}

async function main(): Promise<void> {
  const restaurants = restaurantRows(readCsv('restaurants.csv'));
  const dishes = dishRows(readCsv('dishes.csv'));
  const client = await pool.connect();

  try {
    await client.query('begin');
    await batchUpsert(
      client,
      'restaurants',
      ['id', 'name', 'city', 'cuisine', 'description', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'],
      restaurants,
    );
    await batchUpsert(
      client,
      'dishes',
      ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'],
      dishes,
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  const counts = await pool.query<{
    restaurant_count: number;
    dish_count: number;
    closed_restaurant_count: number;
  }>(`
    select
      (select count(*)::int from restaurants) as restaurant_count,
      (select count(*)::int from dishes) as dish_count,
      (select count(*)::int from restaurants where is_open = false) as closed_restaurant_count
  `);
  const distinct = await pool.query<{
    veg_types: string[];
    spice_levels: number[];
    allergens: string[];
  }>(`
    select
      (select array_agg(distinct veg_type order by veg_type) from dishes) as veg_types,
      (select array_agg(distinct spice_level order by spice_level) from dishes) as spice_levels,
      (select array_agg(distinct allergen order by allergen)
       from dishes cross join lateral unnest(allergens) as allergen) as allergens
  `);

  console.log(
    JSON.stringify(
      {
        ...counts.rows[0],
        distinct: distinct.rows[0],
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} catch {
  console.error('Seed failed; check the CSV files, backend/.env, and database access.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
