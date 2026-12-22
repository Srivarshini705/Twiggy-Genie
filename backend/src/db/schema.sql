create extension if not exists pgcrypto;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text not null,
  address text not null default '',
  city text not null,
  lat double precision,
  lng double precision,
  diet text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  budget numeric(10,2) not null check (budget > 0),
  created_at timestamptz not null default now()
);

create table if not exists restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text not null default '',   -- UNTRUSTED, stored verbatim
  lat double precision not null,
  lng double precision not null,
  rating numeric(2,1),
  open_hours text,
  is_open boolean not null,
  price_band text
);

create table if not exists dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id),
  name text not null,
  veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level int not null,
  allergens text[] not null default '{}',
  price numeric(10,2) not null check (price >= 0),
  prep_minutes int not null,
  rating numeric(2,1)
);

create table if not exists carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  extra_allergens text[] not null default '{}',  -- "no peanuts" said in chat
  version int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists cart_items (
  cart_id uuid not null references carts(id) on delete cascade,
  dish_id text not null references dishes(id),
  quantity int not null check (quantity between 1 and 20),
  primary key (cart_id, dish_id)
);

create table if not exists order_previews (
  confirmation_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  cart_id uuid not null references carts(id) on delete cascade,
  cart_version int not null,
  snapshot jsonb not null,
  total numeric(10,2) not null,
  max_total numeric(10,2) not null,
  level int not null default 1 check (level in (1,2)),  -- 2 = high-value re-confirm
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  confirmation_id uuid not null unique references order_previews(confirmation_id),
  total numeric(10,2) not null,
  address text not null,
  eta_minutes int not null,
  placed_at timestamptz not null default now(),
  cancelled_at timestamptz
);

create table if not exists order_items (
  order_id uuid not null references orders(id) on delete cascade,
  dish_id text not null references dishes(id),
  name text not null,
  unit_price numeric(10,2) not null,
  quantity int not null check (quantity > 0),
  primary key (order_id, dish_id)
);

create index if not exists restaurants_lower_city_is_open_idx
  on restaurants (lower(city), is_open);
create index if not exists dishes_restaurant_id_idx
  on dishes (restaurant_id);
create index if not exists orders_user_id_placed_at_idx
  on orders (user_id, placed_at desc);

-- Supabase exposes `public` through its Data API. RLS with no policies blocks it.
-- The backend connects as the table owner and is unaffected.
alter table users enable row level security;
alter table restaurants enable row level security;
alter table dishes enable row level security;
alter table carts enable row level security;
alter table cart_items enable row level security;
alter table order_previews enable row level security;
alter table orders enable row level security;
alter table order_items enable row level security;
