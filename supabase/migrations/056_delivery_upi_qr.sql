-- Static merchant UPI QR for delivery (admin Finance tab).
-- URL stored in system_settings key delivery_upi_qr: { "imageUrl": "..." }

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'finance-assets',
  'finance-assets',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Finance assets are publicly accessible" on storage.objects;
create policy "Finance assets are publicly accessible"
  on storage.objects
  for select
  using (bucket_id = 'finance-assets');

drop policy if exists "Admins can upload finance assets" on storage.objects;
create policy "Admins can upload finance assets"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'finance-assets'
    and public.current_role() in ('ops_admin', 'super_admin')
  );

drop policy if exists "Admins can update finance assets" on storage.objects;
create policy "Admins can update finance assets"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'finance-assets'
    and public.current_role() in ('ops_admin', 'super_admin')
  )
  with check (
    bucket_id = 'finance-assets'
    and public.current_role() in ('ops_admin', 'super_admin')
  );

drop policy if exists "Admins can delete finance assets" on storage.objects;
create policy "Admins can delete finance assets"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'finance-assets'
    and public.current_role() in ('ops_admin', 'super_admin')
  );

comment on table public.system_settings is
  'Key/value config. delivery_upi_qr holds { imageUrl } for the global delivery UPI scanner.';