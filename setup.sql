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

-- =====================================================================
--  5) ХАМГААЛАЛТ (2026-12 шинэчлэл) — хуурамч ирц, эрх авахаас сэргийлнэ
--     • «Удирдлага» (mgr) эрхийг зөвхөн админ өгнө
--     • Ирцийг зөвхөн өөрөө, өнөөдрийнхөө, СЕРВЕРИЙН цагаар бүртгэнэ (утасны цагийг өөрчилж хуурах боломжгүй)
--     • Оффисын байршил тохируулсан бол «Ирлээ»-г зөвхөн оффис дотроос дарна
--     • Чөлөөг зөвхөн удирдлага/админ шийдвэрлэнэ, өөрийнхөө хүсэлтийг батлахгүй
--     • Бусдын мессеж, сэтгэгдэл, саналыг засаж устгах боломжгүй
-- =====================================================================
create or replace function public.is_mgr() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.docs where coll = 'members' and id = auth.uid()::text and data->>'mgr' = 'true');
$$;
grant execute on function public.is_mgr() to authenticated;

-- Хоёр цэгийн хоорондох зай (метр)
create or replace function public.geo_dist(lat1 float8, lng1 float8, lat2 float8, lng2 float8) returns float8
language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

create or replace function public.docs_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  adm boolean;
  mgr boolean;
  existing boolean := false;
  r public.docs;
  loc timestamp := now() at time zone 'Asia/Ulaanbaatar';
  today text := to_char(loc, 'YYYY-MM-DD');
  hm text := to_char(loc, 'HH24:MI');
  office jsonb;
  d float8;
begin
  -- Сервер (service role, SQL editor) — хязгааргүй
  if me is null then return coalesce(new, old); end if;
  adm := public.is_admin();
  if adm then
    if tg_op = 'INSERT' then new.uid := coalesce(new.uid, me); end if;
    if tg_op = 'UPDATE' then new.uid := old.uid; end if;
    return coalesce(new, old);
  end if;
  mgr := public.is_mgr();

  -- INSERT ... ON CONFLICT (upsert): мөр байгаа бол UPDATE-ийн шалгалт ажиллана
  if tg_op = 'INSERT' then
    select * into r from public.docs where coll = new.coll and id = new.id;
    existing := found;
    if existing then return new; end if;
    new.uid := me;
  elsif tg_op = 'UPDATE' then
    new.uid := old.uid;
  end if;

  -- Ажилтны профайл: «удирдлага» эрхийг өөртөө өгөх боломжгүй
  if coalesce(new.coll, old.coll) = 'members' and tg_op <> 'DELETE' then
    if tg_op = 'INSERT' then new.data := new.data - 'mgr';
    elsif old.data ? 'mgr' then new.data := jsonb_set(new.data, '{mgr}', old.data->'mgr');
    else new.data := new.data - 'mgr'; end if;
  end if;

  -- Ирц
  if coalesce(new.coll, old.coll) = 'attendance' then
    if tg_op = 'DELETE' then raise exception 'Ирцийг зөвхөн админ устгана'; end if;
    if tg_op = 'INSERT' then
      if new.id <> me::text || '_' || today then raise exception 'Зөвхөн өнөөдрийн өөрийн ирцийг бүртгэнэ'; end if;
      select data into office from public.docs where coll = 'settings' and id = 'office';
      if office is not null and office->>'on' = '1' then
        if new.data->'geo' is null or new.data->'geo'->>'lat' is null then
          raise exception 'Байршил тодорхойгүй — утасныхаа байршлыг (GPS) зөвшөөрнө үү';
        end if;
        d := public.geo_dist((office->>'lat')::float8, (office->>'lng')::float8,
                             (new.data->'geo'->>'lat')::float8, (new.data->'geo'->>'lng')::float8)
             - least(coalesce((new.data->'geo'->>'acc')::float8, 0), 100);
        if d > coalesce((office->>'radius')::float8, 150) then
          raise exception 'Та оффисоос % м зайтай байна. Ирцийг зөвхөн оффис дотроос бүртгэнэ.', round(d);
        end if;
      end if;
      new.data := new.data || jsonb_build_object('uid', me::text, 'date', today, 'in', hm, 'out', '');
    else -- UPDATE
      if old.uid <> me then raise exception 'Бусдын ирцийг өөрчлөх боломжгүй'; end if;
      new.data := new.data || jsonb_build_object('uid', old.data->'uid', 'date', old.data->'date', 'in', old.data->'in');
      if coalesce(old.data->>'out', '') = '' and coalesce(new.data->>'out', '') <> '' then
        new.data := new.data || jsonb_build_object('out', hm);
      else
        new.data := new.data || jsonb_build_object('out', coalesce(old.data->'out', '""'::jsonb));
      end if;
    end if;
    return new;
  end if;

  -- Чөлөө, амралт
  if coalesce(new.coll, old.coll) = 'leaves' then
    if tg_op = 'INSERT' then
      new.data := (new.data - 'decidedBy' - 'decidedAt') || jsonb_build_object('uid', me::text, 'status', 'pending');
    elsif tg_op = 'UPDATE' then
      if old.data->>'status' is distinct from new.data->>'status' or old.data->>'decidedBy' is distinct from new.data->>'decidedBy' then
        if not mgr then raise exception 'Чөлөөг зөвхөн удирдлага шийдвэрлэнэ'; end if;
        if old.uid = me then raise exception 'Өөрийнхөө хүсэлтийг өөрөө шийдвэрлэх боломжгүй'; end if;
        new.data := new.data || jsonb_build_object('decidedBy', me::text);
      elsif old.uid <> me and not mgr then raise exception 'Бусдын хүсэлтийг өөрчлөх боломжгүй';
      end if;
      new.data := new.data || jsonb_build_object('uid', old.data->'uid');
    else -- DELETE
      if not (mgr or (old.uid = me and old.data->>'status' = 'pending')) then
        raise exception 'Зөвхөн шийдвэрлэгдээгүй өөрийн хүсэлтээ цуцална';
      end if;
    end if;
    return coalesce(new, old);
  end if;

  -- Зарлал, санаа: зохиогч эсвэл удирдлага засна
  if coalesce(new.coll, old.coll) in ('anns', 'ideas') and tg_op <> 'INSERT' then
    if old.uid <> me and not mgr then raise exception 'Зөвхөн зохиогч эсвэл удирдлага өөрчилнө'; end if;
    return coalesce(new, old);
  end if;

  -- Хувийн бичлэгүүд: зөвхөн эзэн нь засна, устгана
  if coalesce(new.coll, old.coll) in ('messages', 'comments', 'annReads', 'reactions', 'votes', 'ideaVotes', 'wishes') then
    if tg_op = 'INSERT' then
      if new.data ? 'uid' then new.data := new.data || jsonb_build_object('uid', me::text); end if;
      return new;
    end if;
    if old.uid = me then return coalesce(new, old); end if;
    -- Эцэг бичлэг (ажил, санал асуулга, санаа) устсан бол хүүхдийг нь цэвэрлэж болно
    if tg_op = 'DELETE' and (
         mgr
      or (old.coll = 'comments'  and not exists (select 1 from public.docs where coll = 'tasks' and id = old.data->>'taskId'))
      or (old.coll = 'votes'     and not exists (select 1 from public.docs where coll = 'polls' and id = old.data->>'pollId'))
      or (old.coll = 'ideaVotes' and not exists (select 1 from public.docs where coll = 'ideas' and id = old.data->>'ideaId'))) then
      return old;
    end if;
    raise exception 'Бусдын бичлэгийг өөрчлөх боломжгүй';
  end if;

  return coalesce(new, old);
end $$;

drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update or delete on public.docs
  for each row execute function public.docs_guard();

-- Оффисын байршлыг уншиж болно (ажилтны апп ирц шалгахад хэрэгтэй) — settings аль хэдийн уншигдана.

-- =====================================================================
--  6) PUSH МЭДЭГДЭЛ — утсанд мэдэгдэл очих (README-ийн «Push мэдэгдэл» хэсгийг үзнэ үү)
-- =====================================================================
create table if not exists public.push_subs (
  endpoint text primary key,
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sub jsonb not null,
  ua text,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists push_own on public.push_subs;
create policy push_own on public.push_subs for all to authenticated
  using (uid = auth.uid()) with check (uid = auth.uid() and public.is_member());
grant select, insert, update, delete on public.push_subs to authenticated;

-- Push-ийн түлхүүр (Edge Function анх ажиллахдаа өөрөө үүсгэнэ; зөвхөн серверт харагдана)
create table if not exists public.push_config (
  id int primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null
);
alter table public.push_config enable row level security;

-- Нэг мэдэгдлийг давхар илгээхгүйн тулд (зөвхөн серверт)
create table if not exists public.push_log (
  key text primary key,
  at timestamptz not null default now()
);
alter table public.push_log enable row level security;

-- Edge Function (service_role) хандах эрх
grant usage on schema public to service_role;
grant select on public.docs, public.profiles to service_role;
grant select, insert, update, delete on public.push_subs, public.push_config, public.push_log to service_role;

-- Шинэ бичлэг орох бүрт Edge Function «push»-ийг дуудна (pg_net).
-- Edge Function нь өгөгдлийг өөрөө дахин уншиж шалгадаг тул нууц түлхүүр энд хэрэггүй.
create extension if not exists pg_net with schema extensions;
create or replace function public.notify_push() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.coll not in ('messages', 'tasks', 'comments', 'anns', 'leaves', 'meetings') then return new; end if;
  perform net.http_post(
    url := 'https://lggfxiigontuwggzcjgn.supabase.co/functions/v1/push',
    body := jsonb_build_object('coll', new.coll, 'id', new.id),
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 5000);
  return new;
exception when others then
  return new; -- мэдэгдэл бүтэлгүйтсэн ч өгөгдөл хадгалагдана
end $$;
drop trigger if exists docs_push on public.docs;
create trigger docs_push after insert or update on public.docs
  for each row execute function public.notify_push();

-- Бэлэн! Одоо апп-аа нээгээд хамгийн түрүүнд ӨӨРӨӨ бүртгүүлээрэй — та автоматаар админ болно.
