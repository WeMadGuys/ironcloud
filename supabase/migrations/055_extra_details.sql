-- Rider collects age, stains, and express per piece when this is on.
alter table public.pricing_rules
  add column if not exists extra_details_enabled boolean not null default false;

comment on column public.pricing_rules.extra_details_enabled is
  'When true, pickup asks age, stains, and express for each piece. Express doubles that piece.';

-- Null when the service does not collect extra details.
alter table public.order_items
  add column if not exists extra_details jsonb;

comment on column public.order_items.extra_details is
  'Per-piece age, stains, and express. One order line per piece when set.';
