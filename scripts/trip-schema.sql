-- Storage for /trip/. Safe to run more than once.
-- The tables are closed to the public key. The two functions are the only way in,
-- and both need the room id, which can only be worked out from the trip password.

create table if not exists public.trip_rooms (
  room text primary key check (room ~ '^[0-9a-f]{64}$'),
  rev bigint not null default 0
);

create table if not exists public.trip_items (
  room text not null references public.trip_rooms (room) on delete cascade,
  id text not null check (length(id) between 1 and 64),
  data text not null check (length(data) <= 20000),
  rev bigint not null,
  primary key (room, id)
);

alter table public.trip_rooms enable row level security;
alter table public.trip_items enable row level security;
revoke all on public.trip_rooms, public.trip_items from public, anon, authenticated;

-- Everything newer than p_since, or null if there is no such trip.
create or replace function public.trip_pull(p_room text, p_since bigint)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('rev', r.rev, 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'data', i.data, 'rev', i.rev) order by i.rev)
    from public.trip_items i where i.room = r.room and i.rev > p_since), '[]'::jsonb))
  from public.trip_rooms r where r.room = p_room;
$$;

-- Saves one item if p_base is still its latest revision; otherwise returns the
-- newer version so the caller can merge.
create or replace function public.trip_push(p_room text, p_id text, p_data text, p_base bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  cur public.trip_items;
  new_rev bigint;
begin
  -- Row lock: writes to one trip happen one at a time.
  perform 1 from public.trip_rooms where room = p_room for update;
  if not found then raise exception 'no such trip'; end if;

  select * into cur from public.trip_items where room = p_room and id = p_id;
  if found and cur.rev <> p_base then
    return jsonb_build_object('ok', false, 'rev', cur.rev, 'data', cur.data);
  end if;
  if not found and (select count(*) from public.trip_items where room = p_room) >= 500 then
    raise exception 'trip is full';
  end if;

  update public.trip_rooms set rev = rev + 1 where room = p_room returning rev into new_rev;
  insert into public.trip_items (room, id, data, rev) values (p_room, p_id, p_data, new_rev)
    on conflict (room, id) do update set data = excluded.data, rev = excluded.rev;
  return jsonb_build_object('ok', true, 'rev', new_rev);
end;
$$;

revoke all on function public.trip_pull(text, bigint) from public;
revoke all on function public.trip_push(text, text, text, bigint) from public;
grant execute on function public.trip_pull(text, bigint) to anon;
grant execute on function public.trip_push(text, text, text, bigint) to anon;
