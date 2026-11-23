-- 142_registration_email_otp.sql
-- =============================================================
-- Registration email verification (OTP) — DB half.
--
-- The public registration form now requires the visitor to prove ownership
-- of the email address BEFORE the students row can be inserted:
--
--   * send_registration_code edge function (verify_jwt = false, mirrors the
--     120 send_password_reset half) mints an 8-char code from the same
--     unambiguous alphabet, stores ONLY its SHA-256 here, and delivers it
--     through the Brevo HTTP API (same secrets as the reset flow).  Unlike
--     the reset flow there is NO anti-enumeration contract: an email that
--     already belongs to a students/adminprofiles row is rejected outright —
--     the unique-constraint error on the insert leaks exactly the same fact,
--     and "this email is taken" is actionable feedback during registration.
--   * verify_registration_email (this file, SECURITY DEFINER, granted to
--     anon) hashes the submitted code and flips the row to verified — it
--     does NOT consume it.  The verified row becomes the insert gate.
--   * students_require_verified_email — a BEFORE INSERT trigger on students
--     that gates ONLY anonymous inserts (the public form): the new row's
--     email must have a verified, unconsumed, unexpired code row, which the
--     trigger then consumes.  Staff creation paths (authenticated /
--     service_role / direct SQL) are untouched.  Without this trigger the
--     whole flow would be cosmetic — the anon SPA could post to
--     /rest/v1/students directly and skip verification.
--
-- Hash convention (022/120): sha256 hex of upper(trim(code)) — the
-- plaintext code lives just long enough to be emailed.  Code guessing is
-- fed into the SAME 023 login lockout the reset RPC uses (login_guard /
-- record_login_outcome), so failures here count against the shared counter.
--
-- Lifecycle of a code row:
--   created (verified=false, consumed=false)   by the edge function
--   -> verified=true, expiry extended to +24h  by verify_registration_email
--   -> consumed=true                           by the students insert trigger
--   A re-send consumes every previous UNVERIFIED row (only the newest code
--   is ever verifiable) but never touches a verified row — the insert gate
--   must survive a stray resend while the visitor double-checks the form.
-- =============================================================

-- ---------------------------------------------------------------------
-- 1) registration_email_codes — short-lived OTP rows bound to an EMAIL
--    (no account exists yet at send time).  RLS on with NO policies: the
--    edge function writes through the service role and the definer RPC /
--    trigger read; anon/authenticated get nothing over PostgREST (same
--    convention as password_reset_codes from 120).
-- ---------------------------------------------------------------------
create table if not exists public.registration_email_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,          -- stored lowercased by the edge function
  code_hash text not null,      -- sha256 hex of upper(trim(code)) — 022 derivation
  expires_at timestamptz not null,
  verified boolean not null default false,
  verified_at timestamptz,
  consumed boolean not null default false,
  created_at timestamptz not null default now()
);

-- Verify lookup: newest unconsumed row for the email + code hash.
create index if not exists registration_email_codes_verify_idx
  on public.registration_email_codes (email, code_hash, created_at desc)
  where consumed = false;

-- Insert-gate lookup: newest verified, unconsumed, unexpired row.
create index if not exists registration_email_codes_gate_idx
  on public.registration_email_codes (email, created_at desc)
  where verified = true and consumed = false;

-- Plain (not expression) index: the edge function queries email = <lower>
-- for its throttle counts (same shape as 120).
create index if not exists registration_email_codes_email_created_idx
  on public.registration_email_codes (email, created_at desc);

alter table public.registration_email_codes enable row level security;

-- ---------------------------------------------------------------------
-- 2) verify_registration_email — code check only (no password here; the
--    registration insert happens later through the normal anon path and
--    is gated by the trigger below).  SECURITY DEFINER because the caller
--    is the anon SPA (pre-registration, no session spine identity yet);
--    the code hash + lockout are the gate.
-- ---------------------------------------------------------------------
create or replace function public.verify_registration_email(
  p_email text,
  p_code text
)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_identifier text;
  v_code_hash text;
  v_ip inet;
  v_headers jsonb;
  v_row public.registration_email_codes%rowtype;
begin
  v_identifier := lower(btrim(coalesce(p_email, '')));

  -- Codes are uppercase-only (edge function alphabet); accept what the
  -- user typed in any case, then hash exactly what was stored (120 hash
  -- derivation).
  v_code_hash := encode(
    sha256(convert_to(coalesce(upper(btrim(p_code)), ''), 'UTF8')),
    'hex'
  );

  -- 023 pattern: derive the client IP from x-forwarded-for (absent or
  -- malformed header -> NULL, per-IP throttle skipped).
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
    v_ip := nullif(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1), '')::inet;
  exception when others then
    v_ip := null;
  end;

  -- Shared lockout with the login RPCs + verify_password_reset (SEC-03): a
  -- locked identifier/IP gets the identical text as a bad code — never an
  -- oracle.
  if not public.login_guard(v_identifier, v_ip) then
    raise exception 'Invalid or expired verification code';
  end if;

  select * into v_row
    from public.registration_email_codes c
   where c.email = v_identifier
     and c.code_hash = v_code_hash
     and c.consumed = false
     and c.expires_at > now()
   order by c.created_at desc
   limit 1;

  if v_row.id is null then
    perform public.record_login_outcome(v_identifier, v_ip, false);
    raise exception 'Invalid or expired verification code';
  end if;

  -- Flip to verified WITHOUT consuming: the row is now the insert gate.
  -- The expiry is pushed out so a visitor who verifies at minute 14 of the
  -- 15-minute code TTL still has a comfortable window to hit Submit — the
  -- short TTL bounds how long a code can be *verified*, not how long the
  -- verification stays valid.
  update public.registration_email_codes
     set verified = true,
         verified_at = now(),
         expires_at = greatest(expires_at, now() + interval '24 hours')
   where id = v_row.id;

  -- Success clears the shared failure counter (same row the login RPCs use).
  perform public.record_login_outcome(v_identifier, v_ip, true);
end;
$$;

-- ---------------------------------------------------------------------
-- 3) students_require_verified_email — BEFORE INSERT gate on students.
--    SECURITY DEFINER so it can read registration_email_codes through the
--    no-policy RLS (the row is reached as the table owner).  The anon check
--    therefore reads the `role` GUC that PostgREST sets per request
--    (anon / authenticated / service_role); direct SQL never sets it, and
--    current_user inside the definer body is the table owner — both
--    non-anon paths skip the gate, so staff creation flows never see it.
-- ---------------------------------------------------------------------
create or replace function public.enforce_registration_email_verified()
returns trigger
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_request_role text;
  v_gate_id uuid;
begin
  v_request_role := coalesce(current_setting('role', true), current_user);
  if v_request_role <> 'anon' then
    return new;
  end if;

  select c.id into v_gate_id
    from public.registration_email_codes c
   where c.email = lower(btrim(coalesce(new.email, '')))
     and c.verified = true
     and c.consumed = false
     and c.expires_at > now()
   order by c.created_at desc
   limit 1;

  if v_gate_id is null then
    raise exception 'Email not verified. Please verify your email address before registering.';
  end if;

  -- One verification = one registration.  A failed insert (duplicate LRN,
  -- masterlist mismatch raised by the app before this point, constraint
  -- violation) rolls the consumption back with the statement.
  update public.registration_email_codes
     set consumed = true
   where id = v_gate_id;

  return new;
end;
$$;

drop trigger if exists students_require_verified_email on public.students;
create trigger students_require_verified_email
  before insert on public.students
  for each row execute function public.enforce_registration_email_verified();

-- ---------------------------------------------------------------------
-- 4) Grants — repo convention (108): the SPA executes as anon under the
--    custom-auth flow; grant to anon AND authenticated.  The code hash +
--    lockout inside the function are the real gate, not the grant.
-- ---------------------------------------------------------------------
revoke all on function public.verify_registration_email(text, text) from public;
grant execute on function public.verify_registration_email(text, text) to anon;
grant execute on function public.verify_registration_email(text, text) to authenticated;
