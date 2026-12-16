-- =====================================================================
-- Skyrocket database setup
-- Paste this whole file into Supabase: SQL Editor -> New query -> Run.
-- It is safe to run again later (it updates functions and keeps data).
-- =====================================================================
--
-- How the game clock works (no game server needed):
--   * The database picks every crash point in secret (table round_secrets,
--     which players can never read) and stores when the rocket will explode.
--   * Players' browsers call public.sync() every second or so. The first call
--     after the explosion time reveals the crash, settles every bet, and
--     schedules the next launch. Supabase Realtime pushes that change to
--     everyone at once.
--   * Bets, cash outs and stage drops go through the functions below, which
--     check the database clock, so balances can't be faked from a browser.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  id               int primary key default 1 check (id = 1),
  paused           boolean       not null default false,
  min_bet          numeric(14,2) not null default 1,
  max_bet          numeric(14,2) not null default 1000,
  house_edge       numeric(5,4)  not null default 0.03,   -- 3% => players get ~97% back on average
  max_multiplier   numeric(10,2) not null default 1000,
  start_balance    numeric(14,2) not null default 1000,
  refuel_below     numeric(14,2) not null default 100,
  wait_seconds     int           not null default 6,
  updated_at       timestamptz   not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.missions_def (
  id    text primary key,
  title text not null,
  goal  int  not null
);
insert into public.missions_def (id, title, goal) values
  ('play',   'Fly 10 launches', 10),
  ('cash3',  'Cash out at 3× or higher, 3 times', 3),
  ('orbit',  'Reach low orbit: win at 5×+', 1),
  ('lunar',  'Reach the Moon: win at 10×+', 1),
  ('stage',  'Drop a stage twice', 2),
  ('streak', 'Win 3 launches in a row', 1),
  ('early',  'Cash out 5 times below 1.5×', 5)
on conflict (id) do update set title = excluded.title, goal = excluded.goal;

create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  nick       text          not null,
  balance    numeric(14,2) not null default 1000 check (balance >= 0),
  xp         int           not null default 0,
  skin       text          not null default 'classic',
  missions   jsonb         not null default '[]',
  games      int           not null default 0,
  wins       int           not null default 0,
  streak     int           not null default 0,
  best       numeric(10,2) not null default 0,
  net        numeric(14,2) not null default 0,
  is_admin   boolean       not null default false,
  banned     boolean       not null default false,
  created_at timestamptz   not null default now(),
  last_seen  timestamptz   not null default now()
);

create table if not exists public.rounds (
  id         bigint generated always as identity primary key,
  betting_at timestamptz   not null,           -- betting opens
  fly_at     timestamptz   not null,           -- rocket lifts off
  crash      numeric(10,2),                    -- null until it has exploded
  crashed_at timestamptz
);

-- The secret part of each round. No policies => players can never read it.
create table if not exists public.round_secrets (
  round_id bigint primary key references public.rounds (id) on delete cascade,
  crash    numeric(10,2) not null,
  crash_at timestamptz   not null
);

create table if not exists public.bets (
  id           bigint generated always as identity primary key,
  round_id     bigint        not null references public.rounds (id) on delete cascade,
  user_id      uuid          not null references public.profiles (id) on delete cascade,
  nick         text          not null,
  stake        numeric(14,2) not null,          -- what was bet
  amount       numeric(14,2) not null,          -- still flying (half after a stage drop)
  auto_at      numeric(10,2),                   -- auto cash out target
  cashed_at    numeric(10,2),
  payout       numeric(14,2) not null default 0,
  stage_at     numeric(10,2),
  stage_payout numeric(14,2) not null default 0,
  settled      boolean       not null default false,
  created_at   timestamptz   not null default now(),
  unique (round_id, user_id)
);
create index if not exists bets_user_idx on public.bets (user_id);

create table if not exists public.balance_log (
  id         bigint generated always as identity primary key,
  user_id    uuid          not null references public.profiles (id) on delete cascade,
  delta      numeric(14,2) not null,
  reason     text          not null,
  admin_id   uuid,
  created_at timestamptz   not null default now()
);
create index if not exists balance_log_user_idx on public.balance_log (user_id);

-- ---------------------------------------------------------------------
-- Row level security: players can read the public game state and their
-- own profile. Every change goes through the functions further down.
-- ---------------------------------------------------------------------
alter table public.settings      enable row level security;
alter table public.missions_def  enable row level security;
alter table public.profiles      enable row level security;
alter table public.rounds        enable row level security;
alter table public.round_secrets enable row level security;
alter table public.bets          enable row level security;
alter table public.balance_log   enable row level security;

drop policy if exists "read settings" on public.settings;
create policy "read settings" on public.settings for select to authenticated using (true);
drop policy if exists "read missions" on public.missions_def;
create policy "read missions" on public.missions_def for select to authenticated using (true);
drop policy if exists "read rounds" on public.rounds;
create policy "read rounds" on public.rounds for select to authenticated using (true);
drop policy if exists "read bets" on public.bets;
create policy "read bets" on public.bets for select to authenticated using (true);
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));

-- Nobody writes tables directly from the browser.
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
revoke all on public.round_secrets, public.balance_log from anon, authenticated;

-- Live updates for launches and bets.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'rounds') then
    alter publication supabase_realtime add table public.rounds;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'bets') then
    alter publication supabase_realtime add table public.bets;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settings') then
    alter publication supabase_realtime add table public.settings;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
-- Growth rate of the multiplier, per millisecond. Must match RATE in game.js.
create or replace function public._rate() returns double precision
language sql immutable set search_path = '' as $$ select 0.00012::double precision $$;

-- Multiplier shown after ms milliseconds of flight (rounded down to 0.01).
create or replace function public._mult(ms double precision) returns numeric
language sql immutable set search_path = '' as $$
  select (floor(exp(public._rate() * greatest(ms, 0)) * 100) / 100)::numeric(10,2)
$$;

create or replace function public._ms(a timestamptz, b timestamptz) returns double precision
language sql immutable set search_path = '' as $$ select extract(epoch from (b - a)) * 1000 $$;

-- Random number in [0, 1) from the server's secure random generator.
create or replace function public._random01() returns double precision
language sql volatile set search_path = '' as $$
  select (('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint)::double precision / 281474976710656
$$;

create or replace function public._level(xp int) returns int
language sql immutable set search_path = '' as $$ select xp / 150 + 1 $$;

create or replace function public._pick_mission(exclude text[]) returns jsonb
language sql volatile set search_path = '' as $$
  select jsonb_build_object('id', id, 'p', 0)
  from public.missions_def where id <> all (coalesce(exclude, '{}'))
  order by random() limit 1
$$;

create or replace function public._uid() returns uuid
language plpgsql stable set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if u is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  return u;
end $$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- ---------------------------------------------------------------------
-- New players get a profile automatically (guests and Google users alike)
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m jsonb := '[]'; i int; s public.settings;
begin
  select * into s from public.settings where id = 1;
  for i in 1..3 loop
    m := m || jsonb_build_array(public._pick_mission(array(select jsonb_array_elements(m)->>'id')));
  end loop;
  insert into public.profiles (id, nick, balance, missions)
  values (new.id, 'Pilot ' || (1000 + floor(random() * 9000))::int, coalesce(s.start_balance, 1000), m)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- Rounds
-- ---------------------------------------------------------------------
create or replace function public._new_round(start_at timestamptz) returns bigint
language plpgsql security definer set search_path = '' as $$
declare s public.settings; rid bigint; c double precision; f timestamptz;
begin
  select * into s from public.settings where id = 1;
  -- Crash point: P(crash >= x) = (1 - edge) / x, so the average return is (1 - edge).
  c := floor((1 - s.house_edge) / (1 - public._random01()) * 100) / 100;
  c := least(greatest(c, 1), s.max_multiplier);
  f := start_at + make_interval(secs => s.wait_seconds);
  insert into public.rounds (betting_at, fly_at) values (start_at, f) returning id into rid;
  insert into public.round_secrets (round_id, crash, crash_at)
  values (rid, c, f + make_interval(secs => ln(c) / public._rate() / 1000));
  return rid;
end $$;

-- Settle every bet of a round that has just exploded.
create or replace function public._settle_round(rid bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.rounds; b public.bets; top numeric; profit numeric; ev jsonb; st int;
begin
  select * into r from public.rounds where id = rid;
  for b in select * from public.bets where round_id = rid and not settled order by id for update loop
    -- Auto cash out the server can honour even if the player's browser was closed.
    if b.cashed_at is null and b.auto_at is not null and b.auto_at < r.crash then
      b.cashed_at := b.auto_at;
      b.payout := round(b.amount * b.auto_at, 2);
      update public.profiles set balance = balance + b.payout where id = b.user_id;
    end if;
    profit := b.payout + b.stage_payout - b.stake;
    top := greatest(coalesce(b.cashed_at, 0), coalesce(b.stage_at, 0));
    update public.bets set cashed_at = b.cashed_at, payout = b.payout, settled = true where id = b.id;
    update public.profiles p set
      games  = games + 1,
      wins   = wins + (profit > 0)::int,
      streak = case when profit > 0 then streak + 1 else 0 end,
      best   = case when profit > 0 then greatest(best, top) else best end,
      net    = net + profit,
      xp     = xp + 10 + case when profit > 0 then least(100, round(top * 5))::int else 0 end
    where p.id = b.user_id
    returning p.streak into st;
    ev := jsonb_build_object('play', 1);
    if b.cashed_at >= 3 then ev := ev || '{"cash3":1}'; end if;
    if profit > 0 and top >= 5 then ev := ev || '{"orbit":1}'; end if;
    if profit > 0 and top >= 10 then ev := ev || '{"lunar":1}'; end if;
    if b.cashed_at < 1.5 then ev := ev || '{"early":1}'; end if;
    if st >= 3 then ev := ev || '{"streak":1}'; end if;
    perform public._progress(b.user_id, ev);
  end loop;
end $$;

-- Advance mission progress; completed missions pay out and get replaced.
create or replace function public._progress(uid uuid, ev jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare ms jsonb; out jsonb := '[]'; m jsonb; p int; g int; done int := 0; i int;
begin
  select missions into ms from public.profiles where id = uid for update;
  for i in 0 .. jsonb_array_length(ms) - 1 loop
    m := ms -> i;
    if ev ? (m->>'id') then
      p := (m->>'p')::int + (ev->>(m->>'id'))::int;
      select goal into g from public.missions_def where id = m->>'id';
      if g is null or p >= g then
        done := done + 1;
        m := public._pick_mission(array(select jsonb_array_elements(ms || out)->>'id'));
      else
        m := jsonb_build_object('id', m->>'id', 'p', p);
      end if;
    end if;
    out := out || jsonb_build_array(m);
  end loop;
  update public.profiles set missions = out, balance = balance + 100 * done, xp = xp + 60 * done where id = uid;
  if done > 0 then
    insert into public.balance_log (user_id, delta, reason) values (uid, 100 * done, 'mission reward');
  end if;
end $$;

-- Called by every browser about once a second. Reveals finished launches and
-- schedules the next one. Returns the server time and the latest two rounds.
create or replace function public.sync() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.rounds; sec public.round_secrets; s public.settings; t timestamptz;
begin
  perform public._uid();
  select * into l from public.rounds order by id desc limit 1;
  select * into s from public.settings where id = 1;
  t := clock_timestamp();
  if l.id is null
     or (l.crash is null and t >= (select crash_at from public.round_secrets where round_id = l.id))
     or (l.crash is not null and not s.paused) then
    -- Something to do: take the lock and check again (another player may have done it).
    perform pg_advisory_xact_lock(7710001);
    select * into l from public.rounds order by id desc limit 1;
    select * into s from public.settings where id = 1;
    t := clock_timestamp();
    if l.id is null then
      if not s.paused then perform public._new_round(t); end if;
    elsif l.crash is null then
      select * into sec from public.round_secrets where round_id = l.id;
      if t >= sec.crash_at then
        update public.rounds set crash = sec.crash, crashed_at = sec.crash_at where id = l.id;
        perform public._settle_round(l.id);
        if not s.paused then perform public._new_round(greatest(sec.crash_at + interval '3.2 seconds', t)); end if;
      end if;
    elsif not s.paused then
      perform public._new_round(greatest(l.crashed_at + interval '3.2 seconds', t));
    end if;
  end if;
  return jsonb_build_object(
    'now', floor(extract(epoch from clock_timestamp()) * 1000),
    'paused', s.paused,
    'rounds', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from
                (select * from public.rounds order by id desc limit 2) x), '[]'));
end $$;

-- ---------------------------------------------------------------------
-- Player actions
-- ---------------------------------------------------------------------
create or replace function public.place_bet(p_round bigint, p_amount numeric, p_auto numeric default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); pr public.profiles; r public.rounds; s public.settings; amt numeric(14,2);
begin
  select * into s from public.settings where id = 1;
  select * into pr from public.profiles where id = uid for update;
  if pr.id is null then raise exception 'Profile not found'; end if;
  if pr.banned then raise exception 'This account can''t place bets'; end if;
  select * into r from public.rounds where id = p_round;
  if r.id is null or r.crash is not null or clock_timestamp() >= r.fly_at then
    raise exception 'Betting is closed for this launch';
  end if;
  amt := round(p_amount, 2);
  if amt is null or amt < s.min_bet or amt > s.max_bet then
    raise exception 'Bets must be between % and % credits', s.min_bet, s.max_bet;
  end if;
  if amt > pr.balance then raise exception 'Not enough credits'; end if;
  if p_auto is not null and p_auto < 1.01 then raise exception 'Auto cash out must be 1.01× or more'; end if;
  insert into public.bets (round_id, user_id, nick, stake, amount, auto_at)
  values (p_round, uid, pr.nick, amt, amt, round(p_auto, 2));
  update public.profiles set balance = balance - amt, last_seen = now() where id = uid returning balance into pr.balance;
  return jsonb_build_object('balance', pr.balance);
exception when unique_violation then
  raise exception 'You already have a bet on this launch';
end $$;

create or replace function public.cancel_bet(p_round bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); b public.bets; r public.rounds; bal numeric;
begin
  select * into r from public.rounds where id = p_round;
  select * into b from public.bets where round_id = p_round and user_id = uid for update;
  if b.id is null then raise exception 'No bet to cancel'; end if;
  if clock_timestamp() >= r.fly_at then raise exception 'The rocket has already launched'; end if;
  delete from public.bets where id = b.id;
  update public.profiles set balance = balance + b.stake where id = uid returning balance into bal;
  return jsonb_build_object('balance', bal);
end $$;

-- p_at is the multiplier the player saw when they tapped. They get that, or
-- the server's multiplier if lower. Too late (after the explosion) => no pay.
create or replace function public._take(p_round bigint, p_at numeric, half boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); b public.bets; r public.rounds; sec public.round_secrets;
        t timestamptz; m numeric; a numeric; win numeric; part numeric; bal numeric;
begin
  select * into b from public.bets where round_id = p_round and user_id = uid for update;
  if b.id is null or b.settled or b.cashed_at is not null then raise exception 'No active bet on this launch'; end if;
  if half and b.stage_at is not null then raise exception 'Stage already dropped'; end if;
  select * into r from public.rounds where id = p_round;
  select * into sec from public.round_secrets where round_id = p_round;
  t := clock_timestamp();
  if t < r.fly_at then raise exception 'The rocket hasn''t launched yet'; end if;
  if t >= sec.crash_at then
    return jsonb_build_object('ok', false, 'reason', 'late');
  end if;
  m := public._mult(public._ms(r.fly_at, t));
  a := m;
  if p_at is not null and p_at >= 1 and p_at < a then a := round(p_at, 2); end if;
  if not half and b.auto_at is not null and b.auto_at < a then a := b.auto_at; end if;
  a := least(a, sec.crash - 0.01);
  if a < 1 then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
  if half then
    part := round(b.amount / 2, 2);
    win := round(part * a, 2);
    update public.bets set amount = amount - part, stage_at = a, stage_payout = win where id = b.id;
  else
    win := round(b.amount * a, 2);
    update public.bets set cashed_at = a, payout = win where id = b.id;
  end if;
  update public.profiles set balance = balance + win where id = uid returning balance into bal;
  if half then perform public._progress(uid, '{"stage":1}'); select balance into bal from public.profiles where id = uid; end if;
  return jsonb_build_object('ok', true, 'at', a, 'win', win, 'balance', bal);
end $$;

create or replace function public.cash_out(p_round bigint, p_at numeric default null) returns jsonb
language sql security definer set search_path = '' as $$ select public._take(p_round, p_at, false) $$;

create or replace function public.drop_stage(p_round bigint, p_at numeric default null) returns jsonb
language sql security definer set search_path = '' as $$ select public._take(p_round, p_at, true) $$;

create or replace function public.refuel() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); s public.settings; bal numeric;
begin
  select * into s from public.settings where id = 1;
  select balance into bal from public.profiles where id = uid for update;
  if bal >= s.refuel_below then
    raise exception 'Refuel is available when you have less than % credits', s.refuel_below;
  end if;
  update public.profiles set balance = s.start_balance where id = uid;
  insert into public.balance_log (user_id, delta, reason) values (uid, s.start_balance - bal, 'refuel');
  return jsonb_build_object('balance', s.start_balance);
end $$;

create or replace function public.set_nick(p_nick text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); n text;
begin
  n := btrim(regexp_replace(coalesce(p_nick, ''), '[[:cntrl:]<>]', '', 'g'));
  if char_length(n) < 2 or char_length(n) > 18 then raise exception 'Pilot names are 2 to 18 characters'; end if;
  update public.profiles set nick = n where id = uid;
  update public.bets set nick = n where user_id = uid and not settled;
  return jsonb_build_object('nick', n);
end $$;

create or replace function public.set_skin(p_skin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public._uid(); need int; lv int;
begin
  need := case p_skin when 'classic' then 1 when 'glacier' then 3 when 'solar' then 5
                      when 'nightjar' then 8 when 'chrome' then 12 end;
  if need is null then raise exception 'Unknown rocket'; end if;
  select public._level(xp) into lv from public.profiles where id = uid;
  if lv < need then raise exception 'That rocket unlocks at level %', need; end if;
  update public.profiles set skin = p_skin where id = uid;
  return jsonb_build_object('skin', p_skin);
end $$;

-- ---------------------------------------------------------------------
-- Admin (only for profiles with is_admin = true)
-- ---------------------------------------------------------------------
create or replace function public._need_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return auth.uid();
end $$;

create or replace function public.admin_overview() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public._need_admin();
  return jsonb_build_object(
    'players',        (select count(*) from public.profiles),
    'active_24h',     (select count(*) from public.profiles where last_seen > now() - interval '24 hours'),
    'credits',        (select coalesce(sum(balance), 0) from public.profiles),
    'rounds_24h',     (select count(*) from public.rounds where betting_at > now() - interval '24 hours'),
    'wagered_24h',    (select coalesce(sum(b.stake), 0) from public.bets b where b.created_at > now() - interval '24 hours'),
    'paid_24h',       (select coalesce(sum(b.payout + b.stage_payout), 0) from public.bets b where b.created_at > now() - interval '24 hours'),
    'settings',       (select to_jsonb(s) from public.settings s where id = 1));
end $$;

create or replace function public.admin_players(p_search text default '', p_limit int default 100) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public._need_admin();
  return coalesce((select jsonb_agg(x) from (
    select p.id, p.nick, u.email, coalesce(u.is_anonymous, false) as guest, p.balance, p.xp,
           public._level(p.xp) as level, p.games, p.wins, p.net, p.best, p.banned, p.is_admin,
           p.created_at, p.last_seen
    from public.profiles p join auth.users u on u.id = p.id
    where coalesce(p_search, '') = '' or p.nick ilike '%' || p_search || '%'
       or u.email ilike '%' || p_search || '%' or p.id::text = p_search
    order by p.last_seen desc
    limit least(greatest(p_limit, 1), 500)) x), '[]');
end $$;

create or replace function public.admin_adjust(p_user uuid, p_delta numeric, p_reason text default 'admin adjustment') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := public._need_admin(); bal numeric;
begin
  update public.profiles set balance = greatest(0, balance + round(p_delta, 2)) where id = p_user returning balance into bal;
  if bal is null then raise exception 'Player not found'; end if;
  insert into public.balance_log (user_id, delta, reason, admin_id) values (p_user, round(p_delta, 2), coalesce(nullif(p_reason, ''), 'admin adjustment'), me);
  return jsonb_build_object('balance', bal);
end $$;

create or replace function public.admin_set_ban(p_user uuid, p_banned boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public._need_admin();
  update public.profiles set banned = p_banned where id = p_user;
  return jsonb_build_object('banned', p_banned);
end $$;

create or replace function public.admin_update_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.settings;
begin
  perform public._need_admin();
  select * into s from public.settings where id = 1;
  s.paused         := coalesce((p->>'paused')::boolean, s.paused);
  s.min_bet        := coalesce((p->>'min_bet')::numeric, s.min_bet);
  s.max_bet        := coalesce((p->>'max_bet')::numeric, s.max_bet);
  s.house_edge     := coalesce((p->>'house_edge')::numeric, s.house_edge);
  s.max_multiplier := coalesce((p->>'max_multiplier')::numeric, s.max_multiplier);
  s.start_balance  := coalesce((p->>'start_balance')::numeric, s.start_balance);
  s.refuel_below   := coalesce((p->>'refuel_below')::numeric, s.refuel_below);
  s.wait_seconds   := coalesce((p->>'wait_seconds')::int, s.wait_seconds);
  if s.min_bet < 0.01 or s.max_bet < s.min_bet then raise exception 'Check the bet limits'; end if;
  if s.house_edge < 0 or s.house_edge > 0.2 then raise exception 'House edge must be between 0%% and 20%%'; end if;
  if s.max_multiplier < 2 or s.max_multiplier > 100000 then raise exception 'Max multiplier must be between 2 and 100000'; end if;
  if s.wait_seconds < 3 or s.wait_seconds > 30 then raise exception 'Betting time must be 3 to 30 seconds'; end if;
  if s.start_balance < 0 or s.refuel_below < 0 then raise exception 'Balances can''t be negative'; end if;
  update public.settings set paused = s.paused, min_bet = s.min_bet, max_bet = s.max_bet, house_edge = s.house_edge,
    max_multiplier = s.max_multiplier, start_balance = s.start_balance, refuel_below = s.refuel_below,
    wait_seconds = s.wait_seconds, updated_at = now() where id = 1;
  return (select to_jsonb(x) from public.settings x where id = 1);
end $$;

create or replace function public.admin_rounds(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public._need_admin();
  return coalesce((select jsonb_agg(x) from (
    select r.id, r.fly_at, r.crash,
           count(b.id) as bets, coalesce(sum(b.stake), 0) as wagered,
           coalesce(sum(b.payout + b.stage_payout), 0) as paid
    from public.rounds r left join public.bets b on b.round_id = r.id
    where r.crash is not null
    group by r.id order by r.id desc
    limit least(greatest(p_limit, 1), 500)) x), '[]');
end $$;

create or replace function public.admin_player_log(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public._need_admin();
  return coalesce((select jsonb_agg(x) from (
    select delta, reason, created_at from public.balance_log where user_id = p_user order by id desc limit 50) x), '[]');
end $$;

-- Deletes launches (and their bets) older than p_days to keep the free database small.
create or replace function public.admin_cleanup(p_days int default 30) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform public._need_admin();
  delete from public.rounds where betting_at < now() - make_interval(days => greatest(p_days, 1));
  get diagnostics n = row_count;
  return jsonb_build_object('deleted_rounds', n);
end $$;

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.sync(), public.place_bet(bigint, numeric, numeric), public.cancel_bet(bigint),
  public.cash_out(bigint, numeric), public.drop_stage(bigint, numeric), public.refuel(),
  public.set_nick(text), public.set_skin(text), public.is_admin(),
  public.admin_overview(), public.admin_players(text, int), public.admin_adjust(uuid, numeric, text),
  public.admin_set_ban(uuid, boolean), public.admin_update_settings(jsonb), public.admin_rounds(int),
  public.admin_player_log(uuid), public.admin_cleanup(int)
to authenticated;
-- RLS policies call auth.uid(); helpers used inside SECURITY DEFINER code run as the owner.
