-- =====================================================================
-- AZ/seed_students_300_sections.sql
--
-- One-time companion to AZ/seed_students_300.sql: assigns a class
-- section to the 300 synthetic students ALREADY in the database.
--
-- WHY
--   seed_students_300.sql was written before students.section existed
--   (migration 145), so the seeded rows carry section = NULL.  The 145
--   backfill cannot reach them either -- the synthetic roster has no
--   student_masterlist link (masterlist_id IS NULL), which is exactly
--   what that backfill joins on.
--
-- MAPPING (identical to the updated seed_students_300.sql, so the two
--   files always agree)
--   The seed cycles Grade 7..12 every 6 LRNs, so each grade owns exactly
--   50 of the 300.  For the last 3 LRN digits n (001..300):
--     pos_in_grade = (n - 1) / 6                       -> 0..49
--     section      = Sampaguita / Molave / Narra / Ipil / Acacia
--                    picked by pos_in_grade / 10       -> 10 students each
--   => every grade gets 5 sections of exactly 10 students.
--
-- SAFETY
--   * UPDATE only -- no inserts, no deletes.  052's
--     students_no_delete_with_history trigger is irrelevant here; several
--     of these students already carry candidacies/votes (past-election
--     tests) and are only ever updated.
--   * Only rows whose lrn starts with '9999' (the synthetic roster,
--     999900000001..999900000300) are touched -- real students never
--     match the guard below.
--   * Re-runnable: the mapping is deterministic, so a re-run writes the
--     exact same values.
--
-- RUN AS: the SQL editor's owner role.  RLS is enabled on students but
--   not FORCED, so the owner bypasses it (same as the base seed).
-- =====================================================================

begin;

with roster as (
  select
    id,
    -- Position inside the student's grade: the seed cycles Grade 7..12
    -- every 6 LRNs, so (n - 1) / 6 lands 0..49 within each grade.
    (((right(lrn, 3))::int - 1) / 6) as pos_in_grade
  from public.students
  where lrn like '9999%'
    and (right(lrn, 3))::int between 1 and 300
)
update public.students s
set section = (
  array['Sampaguita', 'Molave', 'Narra', 'Ipil', 'Acacia'])[1 + r.pos_in_grade / 10]
from roster r
where s.id = r.id;

commit;

-- ---------------------------------------------------------------------
-- Verify: expect 30 rows (6 grades x 5 sections) with exactly 10
-- students each, and a sectioned total of 300.
-- ---------------------------------------------------------------------
select
  grade_level,
  section,
  count(*) as students
from public.students
where lrn like '9999%'
group by grade_level, section
order by grade_level, section;

select
  count(*) filter (where section is not null) as sectioned_total,
  count(*)                                    as synthetic_total
from public.students
where lrn like '9999%';
