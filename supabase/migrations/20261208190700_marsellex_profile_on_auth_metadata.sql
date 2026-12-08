create or replace function marsellex_private.create_profile()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.raw_app_meta_data ? 'marsellex_login'
     and (tg_op = 'INSERT' or not coalesce(old.raw_app_meta_data ? 'marsellex_login', false)) then
    insert into public.marsellex_user (id, login)
    values (new.id, new.raw_app_meta_data ->> 'marsellex_login');
  end if;
  return new;
end;
$$;

create trigger marsellex_create_profile_on_metadata after update of raw_app_meta_data on auth.users
for each row execute function marsellex_private.create_profile();
