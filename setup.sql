-- =====================================================================
--  Хөгжил баг — Supabase өгөгдлийн сангийн тохиргоо
--  Supabase → SQL Editor → New query → энэ файлын бүх агуулгыг хуулж → RUN
--  Дахин ажиллуулахад аюулгүй (давтан ажиллуулж болно).
-- =====================================================================

-- 1) Хэрэглэгчийн профайл (баталгаажсан эсэх, админ эсэх)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  approved boolean not null default false,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and approved);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and approved and is_admin);
$$;

-- Шинэ хэрэглэгч бүртгүүлэхэд профайл үүсгэнэ. АНХНЫ хэрэглэгч автоматаар АДМИН болно.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first_user boolean;
begin
  select not exists (select 1 from public.profiles where is_admin) into first_user;
  insert into public.profiles (id, email, approved, is_admin)
  values (new.id, new.email, first_user, first_user)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
-- Профайлыг зөвхөн доорх функцээр (админ) өөрчилнө.

create or replace function public.set_member(target uuid, approve boolean, admin boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Зөвхөн админ хийнэ'; end if;
  if target = auth.uid() then raise exception 'Өөрийнхөө эрхийг өөрчлөх боломжгүй'; end if;
  update public.profiles set approved = approve, is_admin = (admin and approve) where id = target;
end $$;
revoke all on function public.set_member(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_member(uuid, boolean, boolean) to authenticated;

-- 2) Апп-ын бүх өгөгдөл (ажил, чат, ирц, гэрээ, файл…) — нэг уян хүснэгтэд
create table if not exists public.docs (
  coll text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  uid uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (coll, id)
);
alter table public.docs replica identity full;
alter table public.docs enable row level security;
create index if not exists docs_coll_updated on public.docs (coll, updated_at desc);

-- Бичих эрх: members → өөрийнхөө профайл (эсвэл админ); settings, kiosk → зөвхөн админ; бусад → бүх баталгаажсан ажилтан
create or replace function public.can_write_doc(c text, i text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_member() and case
    when c = 'members' then i = auth.uid()::text or public.is_admin()
    when c in ('settings', 'kiosk') then public.is_admin()
    else true end;
$$;

drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select to authenticated
  using (public.is_member() and (coll <> 'kiosk' or public.is_admin()));
drop policy if exists docs_insert on public.docs;
create policy docs_insert on public.docs for insert to authenticated
  with check (public.can_write_doc(coll, id));
drop policy if exists docs_update on public.docs;
create policy docs_update on public.docs for update to authenticated
  using (public.can_write_doc(coll, id)) with check (public.can_write_doc(coll, id));
drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated
  using (public.can_write_doc(coll, id));

-- Data API-д хандах эрх (шинэ төслүүдэд автоматаар олгогддоггүй тул тодорхой зааж өгнө)
grant usage on schema public to anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant execute on function public.is_member() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_write_doc(text, text) to authenticated;

-- 3) Шууд шинэчлэлт (чат, ажил бусдад шууд харагдана)
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- 4) Файлын сан (нэг файл 50 МБ хүртэл)
insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', true, 52428800)
on conflict (id) do update set public = true, file_size_limit = 52428800;

drop policy if exists files_upload on storage.objects;
create policy files_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'files' and public.is_member() and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists files_delete on storage.objects;
create policy files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'files' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- Бэлэн! Одоо апп-аа нээгээд хамгийн түрүүнд ӨӨРӨӨ бүртгүүлээрэй — та автоматаар админ болно.
