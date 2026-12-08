create table public.marsellex_user (
  id uuid primary key references auth.users(id) on delete cascade,
  login text not null unique check (login ~ '^[a-z0-9_-]{3,32}$'),
  created_at timestamptz not null default now()
);

alter table public.marsellex_user enable row level security;
revoke all on public.marsellex_user from public, anon, authenticated;
grant select on public.marsellex_user to service_role;

create schema marsellex_private;
revoke all on schema marsellex_private from public, anon, authenticated;

create function marsellex_private.create_profile()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.raw_app_meta_data ? 'marsellex_login' then
    insert into public.marsellex_user (id, login)
    values (new.id, new.raw_app_meta_data ->> 'marsellex_login');
  end if;
  return new;
end;
$$;
revoke all on function marsellex_private.create_profile() from public, anon, authenticated;

create trigger marsellex_create_profile after insert on auth.users
for each row execute function marsellex_private.create_profile();

create table marsellex_private.auth_attempt (
  route text not null,
  client_key text not null,
  minute timestamptz not null,
  attempts integer not null,
  primary key (route, client_key, minute)
);
create index marsellex_auth_attempt_minute on marsellex_private.auth_attempt (minute);
grant usage on schema marsellex_private to service_role;
grant select, insert, update, delete on marsellex_private.auth_attempt to service_role;

create function public.marsellex_allow_attempt(p_route text, p_client_key text)
returns boolean language plpgsql set search_path = ''
as $$
declare
  current_minute timestamptz := date_trunc('minute', now());
  max_attempts integer := case when p_route = 'register' then 4 else 12 end;
  new_count integer;
begin
  delete from marsellex_private.auth_attempt where minute < current_minute - interval '1 hour';
  insert into marsellex_private.auth_attempt as attempt (route, client_key, minute, attempts)
  values (p_route, p_client_key, current_minute, 1)
  on conflict (route, client_key, minute) do update set attempts = attempt.attempts + 1
    where attempt.attempts < max_attempts
  returning attempts into new_count;
  return new_count is not null;
end;
$$;
revoke all on function public.marsellex_allow_attempt(text, text) from public, anon, authenticated;
grant execute on function public.marsellex_allow_attempt(text, text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('marsellex-avatars', 'marsellex-avatars', false, 10000, array['image/jpeg']);

create policy marsellex_avatar_server_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'marsellex-avatars')
  with check (bucket_id <> 'marsellex-avatars');
