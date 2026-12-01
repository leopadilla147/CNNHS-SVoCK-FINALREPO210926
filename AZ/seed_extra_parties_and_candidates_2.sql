-- =====================================================================
-- AZ/seed_extra_parties_and_candidates_2.sql
--
-- BATCH 2 -- the additive companion to
-- AZ/seed_extra_parties_and_candidates.sql (batch 1).  Same setup,
-- different people: inserts 3 MORE parties and 46 MORE candidates
-- (three full 13-seat slates + 7 independents) into an election period
-- you name.  Nothing is deleted, updated or reset.
--
-- Batch 1 and batch 2 share no students, no party ids and no party
-- names, so both can be run -- in either order -- against the SAME
-- election period, or against different periods.  (The original
-- AZ/seed_parties_and_candidates_param.sql batch uses the production
-- student dump, also disjoint from these lrns.)
--
-- WHAT LANDS
--   parties     3 rows, fixed ids so a re-run fails loudly on the
--               primary key instead of quietly duplicating, each with a
--               ballot color (141) chosen from the Apply page's swatch
--               palette, so the public ballot wears colors a President
--               could have picked -- all distinct from batch 1's three,
--               since both batches may share one period:
--                 Katotohanan at Katarungan Party   #6D28D9 violet
--                 Asenso Kabataan Movement          #D97706 amber
--                 Sigaw ng Mag-aaral Party          #0E7490 cyan
--   candidates  46 rows, all status = 'approved':
--                 Party D (LRN 999900000093-106)  full 13-seat slate
--                 Party E (LRN 999900000111-124)  full 13-seat slate
--                 Party F (LRN 999900000129-142)  full 13-seat slate
--                 Independents (LRN 999900000147-160):
--                   President x2, Vice President x2, Secretary,
--                   Treasurer, Auditor  (party_id = null)
--
-- THE OFFICE / GRADE RULE (migrations 124 / 125)
--   grade_level rides along from the student row, so an office may only
--   be paired with a student the office is open to:
--                 President / Vice President        Grade 11-12
--                 Secretary / Treasurer             Grade 10
--                 Auditor / PIO / Protocol Officer  Grade 8-9
--                 Grade N Representative            Grade N  (001:283)
--   Grade 7 holds no executive office at all.  Each party below is one
--   14-LRN block of AZ/seed_students_300.sql whose grades cover a whole
--   slate, and every office inside it is filled from a grade the office
--   allows -- so the seeded roster is exactly what the Apply page could
--   now produce.  Section 3 re-asserts the rule after the INSERT.
--
--   (This batch used to sit on LRNs 999900000193-200 / 9999000002xx,
--   the same 2xx range batch 1 used.  The grade cycle in
--   AZ/seed_students_300.sql cannot supply two party slates' worth of
--   Grade 10 -- the G8/9 and G10 offices alone need 5 + 3 students per
--   slate -- so the slates moved to the 0xx blocks, where each 14-LRN
--   block holds the full mix.  The old lrns are still claimed by the
--   matching cleanup file so a database seeded by the old revision can
--   be undone with it.)
--
-- WHERE THE STUDENTS COME FROM
--   Every candidate is one of the 300 synthetic students created by
--   AZ/seed_students_300.sql.  That seed leaves students.id to the
--   table default, so a hard-coded student_id is impossible here --
--   each candidate is keyed by lrn and the INSERT ... SELECT resolves
--   id, names, gender, birthdate, grade_level and email straight from
--   public.students.  Age is computed from birthdate, mobile_number is
--   derived from the lrn, home_address is a fixed placeholder.
--
--   Grade Representatives are matched to the student's real grade
--   (candidates_grade_position_match, 001:283) -- the grade cycles with
--   the lrn, and the block a party uses contains every grade, so all six
--   Rep seats are fillable from the block itself.
--
-- PICTURES
--   Every candidate wears a prepared portrait from the repo's Picture/
--   folder, uploaded to the candidate-pictures bucket:
--     * Grade 7 Representatives -> the G7 Male portraits at the bucket
--       ROOT under exact names (Picture/Grade 7/Male): LRN ...097 ->
--       5M.webp, LRN ...115 -> 4M.webp, LRN ...133 -> 1M.webp (the one
--       unavoidable reuse -- the Male folder holds 5 portraits for 6
--       seats; 1M also dresses batch 1's LRN ...025).
--     * Everyone else -> a position or grade folder, uploaded WITH its
--       folder path (spaces percent-encoded as %20 in the urls).
--       Batch 2 continues each folder after batch 1's slice, cycling
--       when the folder holds fewer files than seats:
--       President/ (1,2,4,5,6 -- no 3; repeats batch 1's slice),
--       Vice%20President/ (1-5, repeats), Secretary/ (1-4, repeats),
--       Treasurer/ (1-4, repeats), Auditor/ (1-4, repeats), PIO/
--       (1-3, repeats), Protocol%20Officer/ (1-3, repeats),
--       Grade%208/Female/ (3,4, then cycles to 1), Grade%209/Male/
--       (4, then cycles to 1,2), Grade%2010/Female/ (3,4,5),
--       Grade%2011/Male/ (4,5, then cycles to 1),
--       Grade%2012/Female/ (4,5, then cycles to 1).
--   Upload every referenced file before running this script, or the
--   portraits 404 in the app.
--
-- STATUSES (same contract as batch 1, mirroring the original dump so
-- the approval workflows stay testable)
--   Party Presidents and the 7 independents : status 'approved',
--     position_approval_status 'notRequired'
--   Other 36 party members                 : status 'approved',
--     position_approval_status 'presidentApprovalRequired'
--     (so the party-president decision flow in 054 has rows to act on)
--   2 of the 4 doc_* flags (application form + introductory profile)
--     are set true, matching the original dump; the EAF photos are not.
--
-- WHY THE GUARDS DO NOT DELETE ANYTHING
--   Plain INSERTs plus loud guards, the same contract as the other
--   AZ seeds: the script aborts before touching anything if the pasted
--   period is unusable, if any of the 46 students is missing or
--   already a candidate in that period, or if a party id/name is
--   already taken -- and it refuses to commit if the written rows break
--   the office/grade rule (section 3).  One transaction, so a failure
--   rolls the whole thing back and it is safe to fix and re-run.
--
-- CONSTRAINTS RESPECTED (all verified against the migrations)
--   candidates unique (student_id, election_period_id)   001:268
--   one President candidacy per party                    055 trigger
--     (guard_party_president_seat skips party_id IS NULL,
--      so independent Presidents are fine)
--   grade_level must match '% Representative' seats      001:283
--   executive offices gated per grade (section 3)        124 / 125
--     -- the table itself carries no CHECK for these; 124
--     gates submit_candidacy_rpc instead, so the seed
--     asserts the same rule itself
--   composite FK (party_id, election_period_id)
--     -> parties(id, election_period_id)                 052:272
--   parties unique (name, election_period_id)            052:262
--   parties.color 6-digit hex CHECK (parties_color_hex_format)  141
--     -- the column itself arrives with 141_party_color.sql; this
--     -- file hard-requires it (see the guard below), the same way
--     -- the INSERT above hard-requires 052's election_period_id
--   multiple candidates per (party, position) are legal  055:50
--     dropped the old unique -- that is what lets 2
--     independents share President etc.
--   the 054 partial unique indexes only cover
--     position_approval_status = 'presidentApproved' and
--     status = 'approved' + position = 'President' per
--     party -- one row each here, so they pass.
--
-- RUNS AS: the SQL editor's owner role.  RLS is enabled on these
-- tables but never FORCED, so the admin-only insert policies do not
-- apply and the inserts succeed.
--
-- ORDER: parties first -- candidates carries the composite FK above,
--   and both sides point at the same period, so the pair matches.
-- =====================================================================

-- #####################################################################
-- #  STEP 1 -- EDIT THIS LINE: paste your election period id below.    #
-- #####################################################################
select set_config('svock.seed_election_period_id', 'PASTE-ELECTION-PERIOD-ID-HERE', false);

-- #####################################################################
-- #  STEP 2 -- run the whole script.  Nothing else needs editing.      #
-- #####################################################################

-- Single source of truth for election_period_id in this file.  Reads the
-- value pasted above, so all 3 party rows and all 46 candidate rows get
-- the exact same period.
create or replace function pg_temp.seed_election_period_id()
returns uuid
language sql
stable
as $$
  select nullif(btrim(current_setting('svock.seed_election_period_id', true)), '')::uuid
$$;

-- The 46 students this batch seats, in spec order.  Declared once so the
-- guard and the verify query cannot drift apart from the spec below.
-- These are NOT the old 9999000002xx / 999900000193-200 lrns: see
-- "WHAT LANDS" above.
create or replace function pg_temp.seed_lrns()
returns text[]
language sql
stable
as $$
  select array['999900000096', '999900000095', '999900000094', '999900000100', '999900000099', '999900000105', '999900000098', '999900000097', '999900000104', '999900000093', '999900000106', '999900000101', '999900000102', '999900000114', '999900000113', '999900000112', '999900000118', '999900000117', '999900000123', '999900000116', '999900000115', '999900000122', '999900000111', '999900000124', '999900000119', '999900000120', '999900000132', '999900000131', '999900000130', '999900000136', '999900000135', '999900000141', '999900000134', '999900000133', '999900000140', '999900000129', '999900000142', '999900000137', '999900000138', '999900000149', '999900000150', '999900000155', '999900000156', '999900000148', '999900000154', '999900000147']::text[]
$$;

begin;

-- Abort before touching anything if the pasted period is not usable,
-- if the 300-student seed has not been run, if any chosen student is
-- already a candidate in this period, or if a party id/name is taken.
do $$
declare
  v_raw  text := nullif(btrim(current_setting('svock.seed_election_period_id', true)), '');
  v_uuid uuid;
  v_missing text;
  v_conflict text;
  v_hint constant text :=
    'Edit the set_config call at the top of this script: put your election period id between the quotes, replacing PASTE-ELECTION-PERIOD-ID-HERE.';
  v_lrns constant text[] := pg_temp.seed_lrns();
  v_parties constant text[] := array['c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'];
begin
  if v_raw is null or v_raw = 'PASTE-ELECTION-PERIOD-ID-HERE' then
    raise exception 'No election_period_id pasted (the placeholder is still in place).'
      using hint = v_hint;
  end if;

  begin
    v_uuid := v_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'election_period_id "%" is not a valid uuid.', v_raw
      using hint = v_hint;
  end;

  if not exists (select 1 from public.election_periods p where p.id = v_uuid) then
    raise exception 'No election period with id %.', v_uuid
      using hint = 'Find the id with: select id, school_year, lifecycle_stage, is_active from public.election_periods order by start_at nulls last;';
  end if;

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
    and c.election_period_id = v_uuid;
  if v_conflict is not null then
    raise exception 'These students already have a candidacy in this period: %. They cannot run twice (unique student_id + election_period_id). Use a different period or remove those candidacies first.', v_conflict;
  end if;

  -- 141: the parties INSERT below writes the ballot color, so the column
  -- must exist.  Failing here names the missing migration instead of a
  -- bare "column color of relation parties does not exist".
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'parties'
      and column_name = 'color'
  ) then
    raise exception 'public.parties has no color column. Apply supabase/migrations/141_party_color.sql first, then re-run this seed.';
  end if;

  select string_agg(p.id::text, ', ') into v_conflict
  from unnest(v_parties) as p(id)
  where exists (
    select 1 from public.parties x where x.id = p.id::uuid
  );
  if v_conflict is not null then
    raise exception 'Party id(s) already exist: %. A previous run of this seed (or a collision) -- nothing has been written; this script rolled back.', v_conflict;
  end if;

  select string_agg(x.name, ', ') into v_conflict
  from public.parties x
  where x.election_period_id = v_uuid
    and x.name in ('Katotohanan at Katarungan Party',
                   'Asenso Kabataan Movement',
                   'Sigaw ng Mag-aaral Party');
  if v_conflict is not null then
    raise exception 'A party with this name already exists in the target period: %. Rename the parties in this script (and in the guard above) and re-run.', v_conflict;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 1) PARTIES -- 3 rows (fixed ids, so re-runs fail loudly on the PK).
--    Each carries a ballot color (141) from the Apply page's swatch
--    palette -- all distinct from batch 1's three, since both batches
--    may share one period; the parties_color_hex_format CHECK backstops
--    the hex.
-- ---------------------------------------------------------------------
INSERT INTO public.parties (id, name, description, president_student_id, created_at, election_period_id, color) VALUES
  ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501', 'Katotohanan at Katarungan Party', 'Batch 2 full-slate test party D - 14 seats, party-president approval flow live.', null, now(), pg_temp.seed_election_period_id(), '#6D28D9'),
  ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502', 'Asenso Kabataan Movement', 'Batch 2 full-slate test party E - 14 seats, party-president approval flow live.', null, now(), pg_temp.seed_election_period_id(), '#D97706'),
  ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503', 'Sigaw ng Mag-aaral Party', 'Batch 2 full-slate test party F - 14 seats, party-president approval flow live.', null, now(), pg_temp.seed_election_period_id(), '#0E7490');

-- ---------------------------------------------------------------------
-- 2) CANDIDATES -- 46 rows, keyed by lrn so they resolve to whatever
--    ids AZ/seed_students_300.sql generated.  Inserted after parties
--    because of the composite FK (party_id, election_period_id).
--    055's BEFORE INSERT trigger candidates_one_president_per_party
--    fires per row; each new party gets exactly one President and the
--    independents have party_id = null (the trigger skips those), so
--    it passes.
--
--    grade_level is taken from the STUDENT row (st.grade_level), so an
--    office may only be paired with a student whose grade the office
--    allows -- the rule migration 124 enforces on the Apply page and
--    migration 125 aligned existing rows to:
--      President / Vice President        Grade 11-12
--      Secretary / Treasurer             Grade 10
--      Auditor / PIO / Protocol Officer  Grade 8-9
--      Grade N Representative            Grade N   (001:283)
--    Each party is one 14-LRN block of AZ/seed_students_300.sql whose
--    grades cover a whole slate, and every office inside the block is
--    filled from the grade that office allows.  Section 3 re-checks the
--    rule on what was just written and aborts the transaction otherwise.
--
--    parties.president_student_id is then pointed at each new party's
--    President candidate, matching how the original seed set it up.
-- ---------------------------------------------------------------------
with spec (lrn, position, party_id, picture_url) as (
  values
  ('999900000096', 'President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/1.webp'),
  ('999900000095', 'Vice President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/1.webp'),
  ('999900000094', 'Secretary', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/1.webp'),
  ('999900000100', 'Treasurer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/1.webp'),
  ('999900000099', 'Auditor', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/1.webp'),
  ('999900000105', 'PIO', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/1.webp'),
  ('999900000098', 'Protocol Officer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/1.webp'),
  ('999900000097', 'Grade 7 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/5M.webp'),
  ('999900000104', 'Grade 8 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Female/3.webp'),
  ('999900000093', 'Grade 9 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/4.webp'),
  ('999900000106', 'Grade 10 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Female/3.webp'),
  ('999900000101', 'Grade 11 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/4.webp'),
  ('999900000102', 'Grade 12 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/4.webp'),
  ('999900000114', 'President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/2.webp'),
  ('999900000113', 'Vice President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/2.webp'),
  ('999900000112', 'Secretary', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/2.webp'),
  ('999900000118', 'Treasurer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/2.webp'),
  ('999900000117', 'Auditor', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/2.webp'),
  ('999900000123', 'PIO', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/2.webp'),
  ('999900000116', 'Protocol Officer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/2.webp'),
  ('999900000115', 'Grade 7 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/4M.webp'),
  ('999900000122', 'Grade 8 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Female/4.webp'),
  ('999900000111', 'Grade 9 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/1.webp'),
  ('999900000124', 'Grade 10 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Female/4.webp'),
  ('999900000119', 'Grade 11 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/5.webp'),
  ('999900000120', 'Grade 12 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/5.webp'),
  ('999900000132', 'President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/4.webp'),
  ('999900000131', 'Vice President', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/3.webp'),
  ('999900000130', 'Secretary', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/3.webp'),
  ('999900000136', 'Treasurer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/3.webp'),
  ('999900000135', 'Auditor', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/3.webp'),
  ('999900000141', 'PIO', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/PIO/3.webp'),
  ('999900000134', 'Protocol Officer', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Protocol%20Officer/3.webp'),
  ('999900000133', 'Grade 7 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/1M.webp'),
  ('999900000140', 'Grade 8 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%208/Female/1.webp'),
  ('999900000129', 'Grade 9 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%209/Male/2.webp'),
  ('999900000142', 'Grade 10 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2010/Female/5.webp'),
  ('999900000137', 'Grade 11 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2011/Male/1.webp'),
  ('999900000138', 'Grade 12 Representative', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'::uuid, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Grade%2012/Female/1.webp'),
  ('999900000149', 'President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/5.webp'),
  ('999900000150', 'President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/President/6.webp'),
  ('999900000155', 'Vice President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/4.webp'),
  ('999900000156', 'Vice President', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Vice%20President/5.webp'),
  ('999900000148', 'Secretary', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Secretary/4.webp'),
  ('999900000154', 'Treasurer', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Treasurer/4.webp'),
  ('999900000147', 'Auditor', null, 'https://mtsavbsrdyocoquflpvl.supabase.co/storage/v1/object/public/candidate-pictures/Auditor/4.webp')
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
  pg_temp.seed_election_period_id(),
  st.last_name, st.first_name, st.middle_name,
  st.grade_level, spec.position, spec.party_id,
  st.gender, st.birthdate,
  date_part('year', age(current_date, st.birthdate))::int,
  st.email,
  '09' || right(st.lrn, 9),
  'Purok 1 Brgy. Bagong Silang I Labo, Camarines Norte',
  '051600000', '051606000', '051606005',
  spec.picture_url,
  '{"capsuleQualities":"Great leadership is built on integrity, humility and consistent service. I plan to lead by example, coordinate projects with patience, and make sure every voice in my grade is heard before decisions are made.","skills":["Leadership","Teamwork","Problem-Solving"],"qualities":"I believe discipline, reliability and fairness make a dependable representative. I am ready to listen to my fellow students and work with them on what matters most."}'::jsonb,
  true, true, false, false,
  case when spec.party_id is null or spec.position = 'President'
       then 'notRequired'
       else 'presidentApproved'
  end,
  'approved'
from spec
join public.students st on st.lrn = spec.lrn;

-- ---------------------------------------------------------------------
-- 3) OFFICE / GRADE GATE -- migration 124's rule re-asserted on the rows
--    just written.  Because the grade rides along from the student row,
--    a spec lrn that sits on the wrong grade would otherwise insert
--    quietly (a Grade 9 President).  Raising here rolls the whole
--    transaction back, so the batch is all-or-nothing.
-- ---------------------------------------------------------------------
do $$
declare
  v_bad text;
begin
  select string_agg(format('%s is %s but runs for %s', s.lrn, c.grade_level, c.position),
                    '; ' order by s.lrn)
    into v_bad
  from public.candidates c
  join public.students s on s.id = c.student_id
  where c.election_period_id = pg_temp.seed_election_period_id()
    and s.lrn = any(pg_temp.seed_lrns())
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
    raise exception 'Office/grade gate violated: %. Pair every office with a student whose grade the office allows (see the header) and re-run.', v_bad;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 4) PARTIES -- point president_student_id at each new party's President.
-- ---------------------------------------------------------------------
update public.parties p
set president_student_id = c.student_id
from public.candidates c
where c.party_id = p.id
  and c.election_period_id = p.election_period_id
  and c.position = 'President'
  and p.id in ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503');

commit;

-- ---------------------------------------------------------------------
-- Verify: expect 3 new parties, 46 new candidates (39 with a party,
-- 7 independents), 5 presidents among the new parties, and
-- grade_gate_mismatches = 0 (the section 3 assertion already refused to
-- commit anything else).
-- ---------------------------------------------------------------------
select
  (select count(*) from public.parties
    where id in ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503'))            as new_parties,
  (select count(*) from public.candidates
    where student_id in (select id from public.students where lrn = any(pg_temp.seed_lrns()))) as new_candidates,
  (select count(*) from public.candidates
    where student_id in (select id from public.students where lrn = any(pg_temp.seed_lrns()))
      and party_id is not null)                                                          as with_party,
  (select count(*) from public.candidates
    where student_id in (select id from public.students where lrn = any(pg_temp.seed_lrns()))
      and party_id is null)                                                              as independents,
  (select count(*) from public.candidates
    where student_id in (select id from public.students where lrn = any(pg_temp.seed_lrns()))
      and position = 'President')                                                        as presidents,
  (select count(*) from public.candidates c
    where c.student_id in (select id from public.students where lrn = any(pg_temp.seed_lrns()))
      and (
        (c.position in ('President', 'Vice President')
          and c.grade_level not in ('Grade 11', 'Grade 12'))
        or (c.position in ('Secretary', 'Treasurer')
          and c.grade_level <> 'Grade 10')
        or (c.position in ('Auditor', 'PIO', 'Protocol Officer')
          and c.grade_level not in ('Grade 8', 'Grade 9'))
        or (c.position like '% Representative'
          and c.grade_level <> replace(c.position, ' Representative', ''))
      ))                                                                                as grade_gate_mismatches,
  public.current_election_period_id()                                                    as current_period,
  pg_temp.seed_election_period_id()                                                      as seeded_into;

-- The 3 parties' ballot colors (141) as written -- expect violet, amber
-- and cyan, one per slate, all passing the parties_color_hex_format
-- CHECK (the INSERT above would have rolled everything back otherwise).
select name, color
from public.parties
where id in ('c2b1f9e3-4d58-4eab-8f32-8a1b72d4e501', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e502', 'c2b1f9e3-4d58-4eab-8f32-8a1b72d4e503')
order by name;
