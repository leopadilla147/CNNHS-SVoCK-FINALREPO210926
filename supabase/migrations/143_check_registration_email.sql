-- 143_check_registration_email.sql
-- =============================================================
-- Live "already registered?" pre-check for the registration form
-- (REG-EMAIL-02) — the email sibling of 106 check_registration_lrn.
--
-- The public registration form runs anonymously and `students` is
-- insert-only for anon (001 RLS), so the browser cannot see whether an
-- email already belongs to an account.  The send_registration_code edge
-- function already rejects taken emails at Send-click (409) and the 001
-- unique constraints reject them at insert; this RPC moves that feedback
-- EARLIER — the moment the address is fully typed — so the visitor learns
-- before requesting a verification code at all.
--
-- Contract (booleans only, no PII — names and hashes never leave the DB;
-- same shape as the 106 LRN check):
--   { in_students, in_staff }
--   in_students - a students row (any status) already uses this email
--   in_staff    - an adminprofiles row (staff) already uses this email
--
-- NO anti-enumeration contract, deliberately (unlike the 120 reset flow):
-- registration is a claim on a FREE address, the Send-click 409 leaks the
-- same fact, and "this email is taken" is actionable feedback, not an
-- account oracle.  Case-insensitive by design: the 001 unique constraints
-- are case-sensitive but stored rows may be mixed case (the 120 reset
-- lookup handles the same reality), so both sides are lowercased.
-- =============================================================

create or replace function public.check_registration_email(p_email text)
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'in_students', exists (
      select 1 from public.students s
       where lower(btrim(s.email)) = lower(btrim(p_email))
    ),
    'in_staff', exists (
      select 1 from public.adminprofiles a
       where lower(btrim(a.email)) = lower(btrim(p_email))
    )
  );
$$;

revoke all on function public.check_registration_email(text) from public;
grant execute on function public.check_registration_email(text) to anon, authenticated;
