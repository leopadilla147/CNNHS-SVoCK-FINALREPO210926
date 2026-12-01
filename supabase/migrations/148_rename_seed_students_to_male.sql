-- =====================================================================
-- 148_rename_seed_students_to_male.sql
-- AGENTS.md: DB changes ship as numbered migration files; the USER
-- applies them in Supabase.  Idempotent -- re-running writes the same
-- values.
--
-- WHY
--   Three students of the AZ/seed_students_300.sql roster are renamed
--   and re-gendered male (the AZ seeds were updated in the repo
--   alongside this file):
--     999900000042  Andrea Gonzales Bautista -> Andrew    (batch 1,
--                   Party B President)
--     999900000068  Christine Lim Mendoza   -> Christian  (batch 1,
--                   Party C Grade 8 Representative)
--     999900000070  Erika Espiritu Flores   -> Erik       (batch 1,
--                   Party C Grade 10 Representative)
--   A database seeded before this change still holds the old names and
--   genders in two places:
--     * public.students -- the roster rows themselves, and
--     * public.candidates -- the batch seeds and the RPC copy the
--       student row's surname/given_name/gender at insert time, so the
--       already-minted candidacies (current-period batches AND the
--       five past-election periods of AZ/seed_past_elections.sql, which
--       share the candidates table) still say Andrea/Christine/Erika
--       Female.  The 061 snapshot tables store no names -- the
--       past-election list RPCs join candidates live -- so fixing
--       candidates is enough for the homepage too.
--
-- WHAT (two idempotent passes, in order)
--   1. STUDENTS   -- first_name + gender for the three lrns.
--   2. CANDIDATES -- given_name + gender re-copied from the student row
--      for every candidacy of the three students.
--
-- NOTES
--   * The roster deliberately keeps its second Christine Lim Mendoza
--     (999900000188), Erika Espiritu Flores (999900000190) and Andrea
--     Gonzales Bautista (999900000162) untouched -- those students are
--     not candidates in any seed.
--   * Batch 1's LRN ...068 wears the Grade 8/Male and LRN ...070 the
--     Grade 10/Male folder portrait (migrations 147), which now match
--     the male gender.  LRN ...042's President/ portrait is unisex.
--     Batch 2's LRNs ...140/...142 (both female) were re-pointed at
--     the Grade 8/Female and Grade 10/Female portraits in the AZ file.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. STUDENTS
-- ---------------------------------------------------------------------
update public.students
set first_name = 'Andrew', gender = 'Male'
where lrn = '999900000042';

update public.students
set first_name = 'Christian', gender = 'Male'
where lrn = '999900000068';

update public.students
set first_name = 'Erik', gender = 'Male'
where lrn = '999900000070';

-- ---------------------------------------------------------------------
-- 2. CANDIDATES -- re-copy the renamed fields wherever these students
--    already have a candidacy (batch rows in the current period and
--    the past-election rows in the five 5a000000-... periods).
-- ---------------------------------------------------------------------
update public.candidates c
set given_name = s.first_name,
    gender = s.gender
from public.students s
where s.id = c.student_id
  and s.lrn in ('999900000042', '999900000068', '999900000070');

-- ---------------------------------------------------------------------
-- Verify: expect Andrew/Male, Christian/Male, Erik/Male -- and every
-- candidacy of the three carrying the same name and gender (the
-- candidate_names column lists them; each should hold exactly one
-- distinct value).
-- ---------------------------------------------------------------------
select s.lrn,
       s.first_name as student_first_name,
       s.gender     as student_gender,
       string_agg(distinct c.given_name || ' (' || c.gender || ')', ', ') as candidate_names
from public.students s
left join public.candidates c on c.student_id = s.id
where s.lrn in ('999900000042', '999900000068', '999900000070')
group by s.lrn, s.first_name, s.gender
order by s.lrn;
