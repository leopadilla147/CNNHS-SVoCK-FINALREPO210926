-- =====================================================================
-- 145_student_section.sql
-- AGENTS.md: DB changes ship as numbered migration files; the USER
-- applies them in Supabase.  Idempotent and safe to re-run.
--
-- WHAT — students.section: the class section a learner is enrolled in
--   (e.g. "Sampaguita", "Section A").
--
--   The Student Masterlist (docx / xlsx, MASTER-01) has carried a
--   SECTION column since 036 — importStudentMasterlistDocx already
--   writes student_masterlist.section.  This migration lifts the same
--   field onto the students table so that:
--
--   * Registration (MASTER-02): when the typed LRN matches a masterlist
--     row that holds a section, the registration form prefills and locks
--     that value and stores it verbatim.  When the masterlist row has no
--     section, the learner types one — it is required either way.
--   * Student Profile: the section renders beside the grade level.
--   * Student Enrollment: the adviser sees the section per learner.
--
-- HOW — additive only, following the 036 SECTION 3 / 100 pattern:
--   nullable text, no CHECK (section names are free-form school data,
--   same reasoning as student_masterlist.section).  One-time backfill
--   copies the section of every masterlist-linked student so existing
--   approved accounts show it on their profile immediately; rows with
--   no masterlist link (manual registrations) keep NULL until the
--   learner's data is reconciled.
-- =====================================================================

set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- 1) students.section (nullable — legacy rows may stay unmapped)
-- ---------------------------------------------------------------------
alter table public.students
  add column if not exists section text;

comment on column public.students.section is
  'Class section the learner is enrolled in (free-form, e.g. "Sampaguita"). '
  'Required at registration (145); copied from student_masterlist.section '
  'when the LRN matched (MASTER-02) and by the one-time 145 backfill.';

-- ---------------------------------------------------------------------
-- 2) Backfill — masterlist-linked students inherit their section
-- ---------------------------------------------------------------------
update public.students s
set section = m.section
from public.student_masterlist m
where s.masterlist_id = m.id
  and s.section is null
  and m.section is not null;
