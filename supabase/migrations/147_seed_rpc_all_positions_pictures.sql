-- =====================================================================
-- 147_seed_rpc_all_positions_pictures.sql
-- AGENTS.md: DB changes ship as numbered migration files; the USER
-- applies them in Supabase.  Idempotent as a whole (create or replace),
-- but the RPC itself refuses to run twice against the same period.
--
-- WHY
--   146 pointed the RPC's three Grade 7 Representatives at the prepared
--   G7 portraits; every other candidate the RPC mints still reuses a
--   portrait from the shared candidate-pictures pool, so Presidents,
--   Vice Presidents, Secretaries, Treasurers, Auditors, PIOs, Protocol
--   Officers and the Grade 8-12 Representatives wear photos that other
--   seeded candidates also wear.  The repo's Picture/ folder now holds
--   a prepared portrait set for every position and grade
--   (Picture/President, /Vice President, /Secretary, /Treasurer,
--   /Auditor, /PIO, /Protocol Officer and Picture/Grade 8..12/Male and
--   /Female), and the AZ seed scripts seat every candidate in them --
--   the RPC must land the SAME rows, or a script run and an injection
--   of the same batch would differ.  This file re-creates
--   seed_extra_parties_rpc from 146's definition with the remaining 43
--   spec picture_url values swapped; the sidebar itself needs no
--   change.  (Editing 130/142/146 in the repo never touches the
--   deployed function -- migrations only run once -- hence this file,
--   the 139/140/146 precedent.)
--
-- WHAT
--   seed_extra_parties_rpc(p_election_period_id uuid default null)
--     * p_election_period_id null -> resolves the active period via
--       current_election_period_id() (058).
--   146's definition verbatim (130 + 141's colors + the G7 pictures),
--   except:
--     * the remaining 43 spec rows now wear the prepared portraits from
--       the repo's Picture/ folder, uploaded to the candidate-pictures
--       bucket WITH their folder path -- the urls percent-encode the
--       space (Grade%208 = folder "Grade 8"):
--         President/            LRNs ...024/042/060/077/078 -> 1,2,4,5,6
--         Vice%20President/     LRNs ...023/041/059/083/084 -> 1-5
--         Secretary/            LRNs ...022/040/058/076 -> 1-4
--         Treasurer/            LRNs ...028/046/064/082 -> 1-4
--         Auditor/              LRNs ...027/045/063/075 -> 1-4
--         PIO/                  LRNs ...033/051/069 -> 1-3
--         Protocol%20Officer/   LRNs ...026/044/062 -> 1-3
--         Grade%208/Female/     LRNs ...032/050 -> 1,2
--         Grade%208/Male/       LRN  ...068 -> 1
--         Grade%209/Male/       LRNs ...021/039/057 -> 1-3
--         Grade%2010/Female/    LRNs ...034/052 -> 1,2
--         Grade%2010/Male/      LRN  ...070 -> 1
--         Grade%2011/Male/      LRNs ...029/047/065 -> 1-3
--         Grade%2012/Female/    LRNs ...030/048/066 -> 1-3
--       (the President folder holds 1,2,4,5,6 -- no 3 -- so its slice
--       skips 3.)
--       PREREQUISITE: every referenced file must exist in the bucket
--       under its exact key (folder + name) before the RPC runs, or
--       the portraits 404 in the app.  Batch 2 has no RPC -- its rows
--       live only in AZ/seed_extra_parties_and_candidates_2.sql, and
--       were updated in that file.  Already-injected periods keep
--       their old portraits; this migration only changes what FUTURE
--       injections write.
--     * the three Grade 7 Representative spec rows keep 146's
--       root-level portraits, unchanged here:
--         999900000025 -> 1M.webp
--         999900000043 -> 2M.webp
--         999900000061 -> 3M.webp
--     * a guard that refuses to run before 141 is applied (no color
--       column -> a readable error naming the migration, the same
--       guard the AZ seed gained), and
--     * the parties INSERT carries the 141 ballot colors, byte-identical
--       to the AZ seed's parties:
--         Bagong Alab Alliance                       #5C0102 maroon
--         Samahan ng Kabataan Tungo sa Kinabukasan   #1D4ED8 blue
--         Pagbabago at Serbisyo Party                #047857 green
--     * the verify result gains 'party_colors' ({name: color}) so the
--       caller can surface what landed.
--   A faithful port of the seed file, same guards, same rows:
--     * 3 parties, FIXED ids (b1a0f8e2-...401/402/403) so a re-run
--       fails loudly on the PK instead of quietly duplicating
--     * 46 candidates, all status 'approved', keyed by lrn and resolved
--       from public.students (AZ/seed_students_300.sql roster, LRNs
--       999900000021-088):
--         Party A/B/C  full 13-seat slate each  (39 with a party)
--         Independents President x2, VP x2, Secretary,
--                      Treasurer, Auditor        (7, party_id null)
--   GUARDS (same contract as the script — abort BEFORE touching
--   anything, nothing is ever deleted, updated or reset):
--     * the caller must be an active admin on the Electoral Board (or
--       the Chief) — session_identity -> current_app_role /
--       current_commissioner_role, the 080 precedent
--     * the period must exist
--     * parties.color must exist (141_party_color.sql applied)
--     * all 46 students must exist (the 300-student seed runs first)
--     * none of the 46 may already be a candidate in the period
--       (unique student_id + election_period_id, 001:268)
--     * none of the 3 fixed party ids / names may be taken
--   ALL-OR-NOTHING: one RPC call is one transaction.  The office/grade
--   gate (124's rule, re-asserted in section 3 of the script) raises
--   inside the function, which rolls the whole batch back — so a
--   failure leaves the database exactly as it was.
--
-- RETURNS jsonb — the script's verify query, so the sidebar toast can
--   show what landed:
--     new_parties / new_candidates / with_party / independents /
--     presidents / grade_gate_mismatches / seeded_into / party_colors
--
-- AUDIT: one audit_logs row (the 080 posture) so the injection shows in
--   System Logs with the actor id.
-- =====================================================================

create or replace function public.seed_extra_parties_rpc(
  p_election_period_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_period_id uuid;
  v_actor     uuid;
  v_role      text;
  v_missing   text;
  v_conflict  text;
  v_bad       text;
  -- The 46 students this batch seats, in spec order (the script's
  -- pg_temp.seed_lrns()).
  v_lrns constant text[] := array[
    '999900000024', '999900000023', '999900000022', '999900000028', '999900000027',
    '999900000033', '999900000026', '999900000025', '999900000032', '999900000021',
    '999900000034', '999900000029', '999900000030', '999900000042', '999900000041',
    '999900000040', '999900000046', '999900000045', '999900000051', '999900000044',
    '999900000043', '999900000050', '999900000039', '999900000052', '999900000047',
    '999900000048', '999900000060', '999900000059', '999900000058', '999900000064',
    '999900000063', '999900000069', '999900000062', '999900000061', '999900000068',
    '999900000057', '999900000070', '999900000065', '999900000066', '999900000077',
    '999900000078', '999900000083', '999900000084', '999900000076', '999900000082',
    '999900000075']::text[];
  -- The 3 fixed party ids (the script's v_parties guard).
  v_parties constant uuid[] := array[
    'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid,
    'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid,
    'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid];
begin
  -- ---------------------------------------------------------------
  -- 0) GATE — only the Commissioner of Electoral Board (080 stance;
  --    the co-commissioner carries the same commissioner_role, 035).
  -- ---------------------------------------------------------------
  if public.current_app_role() <> 'admin' then
    raise exception 'Only administrators can inject the seed data.';
  end if;

  v_role := public.current_commissioner_role();
  if v_role is null or v_role not in ('electoral_board', 'chief') then
    raise exception 'Only the Commissioner of Electoral Board can inject the seed data.';
  end if;

  -- ---------------------------------------------------------------
  -- 1) PERIOD — the parameter, else the current active period (058).
  --    Guards mirror the script's STEP 1 / do-block: unusable period
  --    -> abort before touching anything.
  -- ---------------------------------------------------------------
  v_period_id := coalesce(p_election_period_id, public.current_election_period_id());

  if v_period_id is null then
    raise exception 'No election period pasted and no active election period exists.';
  end if;

  if not exists (select 1 from public.election_periods p where p.id = v_period_id) then
    raise exception 'No election period with id %.', v_period_id
      using hint = 'Find the id with: select id, school_year, lifecycle_stage, is_active from public.election_periods order by start_at nulls last;';
  end if;

  -- ---------------------------------------------------------------
  -- 2) GUARDS — the script's do-block, verbatim messages.
  -- ---------------------------------------------------------------
  select string_agg(l.lrn, ', ' order by l.lrn) into v_missing
  from unnest(v_lrns) as l(lrn)
  where not exists (
    select 1 from public.students s where s.lrn = l.lrn
  );
  if v_missing is not null then
    raise exception 'These students do not exist: %. Run AZ/seed_students_300.sql first, then re-run this seed.', v_missing;
  end if;

  select string_agg(s.lrn, ', ' order by s.lrn) into v_conflict
  from public.students s
  join public.candidates c on c.student_id = s.id
  where s.lrn = any(v_lrns)
    and c.election_period_id = v_period_id;
  if v_conflict is not null then
    raise exception 'These students already have a candidacy in this period: %. They cannot run twice (unique student_id + election_period_id). Use a different period or remove those candidacies first.', v_conflict;
  end if;

  -- 141: the parties INSERT below writes the ballot color, so the column
  -- must exist.  Failing here names the missing migration instead of a
  -- bare "column color of relation parties does not exist" — the same
  -- guard the AZ seed gained.
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'parties'
      and column_name = 'color'
  ) then
    raise exception 'public.parties has no color column. Apply supabase/migrations/141_party_color.sql first, then re-run the injection.';
  end if;

  select string_agg(p::text, ', ') into v_conflict
  from unnest(v_parties) as p(id)
  where exists (
    select 1 from public.parties x where x.id = p
  );
  if v_conflict is not null then
    raise exception 'Party id(s) already exist: %. A previous run of this seed (or a collision) -- nothing has been written; this script rolled back.', v_conflict;
  end if;

  select string_agg(x.name, ', ') into v_conflict
  from public.parties x
  where x.election_period_id = v_period_id
    and x.name in ('Bagong Alab Alliance',
                   'Samahan ng Kabataan Tungo sa Kinabukasan',
                   'Pagbabago at Serbisyo Party');
  if v_conflict is not null then
    raise exception 'A party with this name already exists in the target period: %. Rename the parties in this script (and in the guard above) and re-run.', v_conflict;
  end if;

  -- ---------------------------------------------------------------
  -- 3) PARTIES — 3 rows (fixed ids, so re-runs fail loudly on the PK).
  --    Parties first: candidates carries the composite FK
  --    (party_id, election_period_id) -> parties(id, election_period_id)
  --    (052:272), and both sides point at the same period.  Each row
  --    carries its 141 ballot color, byte-identical to the AZ seed's
  --    parties so an injection and a script run of the same batch land
  --    identical rows; the parties_color_hex_format CHECK backstops.
  -- ---------------------------------------------------------------
  INSERT INTO public.parties (id, name, description, president_student_id, created_at, election_period_id, color) VALUES
    ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401', 'Bagong Alab Alliance', 'Full-slate test party A - 14 seats, party-president approval flow live.', null, now(), v_period_id, '#5C0102'),
    ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402', 'Samahan ng Kabataan Tungo sa Kinabukasan', 'Full-slate test party B - 14 seats, party-president approval flow live.', null, now(), v_period_id, '#1D4ED8'),
    ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403', 'Pagbabago at Serbisyo Party', 'Full-slate test party C - 14 seats, party-president approval flow live.', null, now(), v_period_id, '#047857');

  -- ---------------------------------------------------------------
  -- 4) CANDIDATES — 46 rows, keyed by lrn so they resolve to whatever
  --    ids the 300-student seed generated.  The spec VALUES are the
  --    script's, byte for byte.  grade_level rides along from the
  --    student row, so an office may only be paired with a student
  --    whose grade the office allows (124/125); section 5 re-checks
  --    the rule on what was just written and aborts otherwise.
  --    055's BEFORE INSERT trigger candidates_one_president_per_party
  --    fires per row; each new party gets exactly one President and
  --    the independents have party_id = null (the trigger skips
  --    those), so it passes.
  -- ---------------------------------------------------------------
  with spec (lrn, position, party_id, picture_url) as (
    values
    ('999900000024', 'President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/1.webp'),
    ('999900000023', 'Vice President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/1.webp'),
    ('999900000022', 'Secretary', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/1.webp'),
    ('999900000028', 'Treasurer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/1.webp'),
    ('999900000027', 'Auditor', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/1.webp'),
    ('999900000033', 'PIO', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/1.webp'),
    ('999900000026', 'Protocol Officer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/1.webp'),
    ('999900000025', 'Grade 7 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/1M.webp'),
    ('999900000032', 'Grade 8 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Female/1.webp'),
    ('999900000021', 'Grade 9 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/1.webp'),
    ('999900000034', 'Grade 10 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Female/1.webp'),
    ('999900000029', 'Grade 11 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/1.webp'),
    ('999900000030', 'Grade 12 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/1.webp'),
    ('999900000042', 'President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/2.webp'),
    ('999900000041', 'Vice President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/2.webp'),
    ('999900000040', 'Secretary', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/2.webp'),
    ('999900000046', 'Treasurer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/2.webp'),
    ('999900000045', 'Auditor', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/2.webp'),
    ('999900000051', 'PIO', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/2.webp'),
    ('999900000044', 'Protocol Officer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/2.webp'),
    ('999900000043', 'Grade 7 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/2M.webp'),
    ('999900000050', 'Grade 8 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Female/2.webp'),
    ('999900000039', 'Grade 9 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/2.webp'),
    ('999900000052', 'Grade 10 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Female/2.webp'),
    ('999900000047', 'Grade 11 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/2.webp'),
    ('999900000048', 'Grade 12 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/2.webp'),
    ('999900000060', 'President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/4.webp'),
    ('999900000059', 'Vice President', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/3.webp'),
    ('999900000058', 'Secretary', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/3.webp'),
    ('999900000064', 'Treasurer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/3.webp'),
    ('999900000063', 'Auditor', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/3.webp'),
    ('999900000069', 'PIO', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/3.webp'),
    ('999900000062', 'Protocol Officer', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/3.webp'),
    ('999900000061', 'Grade 7 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/3M.webp'),
    ('999900000068', 'Grade 8 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Male/1.webp'),
    ('999900000057', 'Grade 9 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/3.webp'),
    ('999900000070', 'Grade 10 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Male/1.webp'),
    ('999900000065', 'Grade 11 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/3.webp'),
    ('999900000066', 'Grade 12 Representative', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/3.webp'),
    ('999900000077', 'President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/5.webp'),
    ('999900000078', 'President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/6.webp'),
    ('999900000083', 'Vice President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/4.webp'),
    ('999900000084', 'Vice President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/5.webp'),
    ('999900000076', 'Secretary', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/4.webp'),
    ('999900000082', 'Treasurer', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/4.webp'),
    ('999900000075', 'Auditor', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/4.webp')
  )
  insert into public.candidates (
    student_id, election_period_id,
    surname, given_name, middle_name,
    grade_level, "position", party_id,
    gender, date_of_birth, age,
    email, mobile_number, home_address,
    home_address_province_code, home_address_city_code, home_address_barangay_code,
    picture_url, leadership_profile,
    doc_application_form, doc_introductory_profile,
    doc_eaf_front, doc_eaf_back,
    position_approval_status, status
  )
  select
    st.id,
    v_period_id,
    st.last_name, st.first_name, st.middle_name,
    st.grade_level, spec.position, spec.party_id,
    st.gender, st.birthdate,
    date_part('year', age(current_date, st.birthdate))::int,
    st.email,
    '09' || right(st.lrn, 9),
    'Purok 1 Brgy. Bagong Silang I Labo, Camarines Norte',
    '051600000', '051606000', '051606005',
    spec.picture_url,
    '{"capsuleQualities":"I believe a great leader stays honest under pressure, plans carefully and empowers others to act. I will bring organized and transparent leadership to the student government and champion programs that help students grow.","skills":["Leadership","Teamwork","Problem-Solving"],"qualities":"I believe discipline, reliability and fairness make a dependable representative. I am ready to listen to my fellow students and work with them on what matters most."}'::jsonb,
    true, true, false, false,
    case when spec.party_id is null or spec.position = 'President'
         then 'notRequired'
         else 'presidentApproved'
    end,
    'approved'
  from spec
  join public.students st on st.lrn = spec.lrn;

  -- ---------------------------------------------------------------
  -- 5) OFFICE / GRADE GATE — 124's rule re-asserted on the rows just
  --    written (the script's section 3).  Because the grade rides
  --    along from the student row, a spec lrn on the wrong grade
  --    would otherwise insert quietly.  Raising here rolls the whole
  --    transaction back, so the batch is all-or-nothing.
  -- ---------------------------------------------------------------
  select string_agg(format('%s is %s but runs for %s', s.lrn, c.grade_level, c.position),
                    '; ' order by s.lrn)
    into v_bad
  from public.candidates c
  join public.students s on s.id = c.student_id
  where c.election_period_id = v_period_id
    and s.lrn = any(v_lrns)
    and (
      (c.position in ('President', 'Vice President')
        and c.grade_level not in ('Grade 11', 'Grade 12'))
      or (c.position in ('Secretary', 'Treasurer')
        and c.grade_level <> 'Grade 10')
      or (c.position in ('Auditor', 'PIO', 'Protocol Officer')
        and c.grade_level not in ('Grade 8', 'Grade 9'))
      or (c.position like '% Representative'
        and c.grade_level <> replace(c.position, ' Representative', ''))
    );
  if v_bad is not null then
    raise exception 'Office/grade gate violated: %. Pair every office with a student whose grade the office allows (see the seed header) and re-run.', v_bad;
  end if;

  -- ---------------------------------------------------------------
  -- 6) PARTIES — point president_student_id at each new party's
  --    President (the script's section 4).
  -- ---------------------------------------------------------------
  update public.parties p
  set president_student_id = c.student_id
  from public.candidates c
  where c.party_id = p.id
    and c.election_period_id = p.election_period_id
    and c.position = 'President'
    and p.id in ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403');

  -- ---------------------------------------------------------------
  -- 7) AUDIT — one System Logs row (080 posture).
  -- ---------------------------------------------------------------
  v_actor := public.current_session_user_id();

  insert into public.audit_logs (actor_id, actor_name, actor_role, action, details, type)
  values (
    v_actor,
    'Commissioner of Electoral Board',
    'admin',
    'Seed Data Injected',
    'The extra-parties seed (3 parties, 46 candidates) was injected into the active election period. Nothing existing was changed or deleted.',
    'warning'
  );

  -- ---------------------------------------------------------------
  -- 8) VERIFY — the script's verify query, as the RPC result so the
  --    sidebar toast can show what landed.  Expect 3 new parties, 46
  --    new candidates (39 with a party, 7 independents), 5 presidents
  --    (3 party + 2 independent), and grade_gate_mismatches = 0 (the
  --    section 5 assertion already refused to commit anything else).
  --    142: party_colors rides along ({name: color}) so the caller can
  --    surface the ballot colors the injection wrote.
  -- ---------------------------------------------------------------
  return jsonb_build_object(
    'new_parties',
      (select count(*) from public.parties
        where id in ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403')),
    'new_candidates',
      (select count(*) from public.candidates
        where student_id in (select id from public.students where lrn = any(v_lrns))
          and election_period_id = v_period_id),
    'with_party',
      (select count(*) from public.candidates
        where student_id in (select id from public.students where lrn = any(v_lrns))
          and election_period_id = v_period_id
          and party_id is not null),
    'independents',
      (select count(*) from public.candidates
        where student_id in (select id from public.students where lrn = any(v_lrns))
          and election_period_id = v_period_id
          and party_id is null),
    'presidents',
      (select count(*) from public.candidates
        where student_id in (select id from public.students where lrn = any(v_lrns))
          and election_period_id = v_period_id
          and position = 'President'),
    'grade_gate_mismatches',
      (select count(*) from public.candidates c
        where c.student_id in (select id from public.students where lrn = any(v_lrns))
          and c.election_period_id = v_period_id
          and (
            (c.position in ('President', 'Vice President')
              and c.grade_level not in ('Grade 11', 'Grade 12'))
            or (c.position in ('Secretary', 'Treasurer')
              and c.grade_level <> 'Grade 10')
            or (c.position in ('Auditor', 'PIO', 'Protocol Officer')
              and c.grade_level not in ('Grade 8', 'Grade 9'))
            or (c.position like '% Representative'
              and c.grade_level <> replace(c.position, ' Representative', ''))
          )),
    'seeded_into', v_period_id,
    'party_colors', (
      select jsonb_object_agg(x.name, x.color order by x.name)
      from public.parties x
      where x.id in ('b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d401', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d402', 'b1a0f8e2-3c47-4d9a-9e21-7f0a61c3d403')
    )
  );
end;
$$;

-- Client-executable (108/080 posture): revoke the default PUBLIC grant,
-- then grant to the two PostgREST roles.  The role gate inside the
-- function is what actually restricts who may run it.
revoke all on function public.seed_extra_parties_rpc(uuid) from public, anon, authenticated;
grant execute on function public.seed_extra_parties_rpc(uuid) to anon, authenticated;
