-- Admins can persist Finance QR URL and other key/value settings.
-- 003 only granted SELECT; upserts from the admin portal failed RLS.

drop policy if exists "admin writes system settings" on public.system_settings;
create policy "admin writes system settings"
  on public.system_settings
  for all
  to authenticated
  using (public.current_role() in ('ops_admin', 'super_admin'))
  with check (public.current_role() in ('ops_admin', 'super_admin'));
