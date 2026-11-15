-- =====================================================================
-- 141_party_color.sql
-- AGENTS.md: DB changes ship as numbered migration files; the USER
-- applies them in Supabase.  Idempotent and safe to re-run.
--
-- WHY
--   The public ballot themes each party from a fixed palette by party
--   order (CurrentElectionPage's THEME_PALETTE), so a slate's color is
--   an accident of alphabetical position.  The party's President should
--   be able to choose the color their slate wears on the ballot.
--
-- WHAT
--   * parties.color — a nullable 6-digit hex (#RRGGBB).  NULL keeps the
--     automatic palette behavior, so existing and color-less parties are
--     unchanged.  The check constraint backstops the format; the RPC
--     validates first so the student sees a readable error.
--   * submit_candidacy_rpc — 124's definition, plus:
--       'create': the new-party INSERT carries the founding President's
--         chosen color (a joiner naming an existing party can never
--         recolor it, because only that INSERT path writes the column).
--       'update': a President candidacy may retint its own party during
--         a revision — the one party field a revision may still touch
--         (name and position stay locked per 111/124).  The key-presence
--         test (jsonb ?) lets the client clear the color back to
--         automatic by sending partyColor: null.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- parties.color — the President's chosen ballot color.
-- ---------------------------------------------------------------------
alter table public.parties add column if not exists color text;

alter table public.parties drop constraint if exists parties_color_hex_format;

alter table public.parties add constraint parties_color_hex_format
  check (color is null or color ~ '^#[0-9A-Fa-f]{6}$');

comment on column public.parties.color is
  'Ballot color chosen by the party''s founding President (6-digit hex). NULL = the public ballot assigns its automatic palette color.';

-- ---------------------------------------------------------------------
-- submit_candidacy_rpc — 124's definition, plus the party color.
-- ---------------------------------------------------------------------
create or replace function public.submit_candidacy_rpc(
  p_action text,
  p_candidate_data jsonb default null,
  p_candidate_id uuid default null,
  p_picture_url text default null,
  p_eaf_front_url text default null,
  p_eaf_back_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_student_id uuid;
  v_actor_id uuid;
  v_election_id uuid;
  v_party_id uuid;
  v_new_id uuid;
  v_result jsonb;
  v_existing record;
  v_student record;
begin
  v_actor_id := public.current_session_user_id();
  if v_actor_id is null then
    raise exception 'Authentication required — candidacy actions must come from a signed-in user.';
  end if;
  if public.current_app_role() != 'student' then
    raise exception 'Only students can manage candidacy applications.';
  end if;
  v_student_id := v_actor_id;

  if p_action = 'finalize' then
    if p_candidate_id is null then
      raise exception 'Candidate ID is required for finalization.';
    end if;

    select * into v_existing
    from public.candidates
    where id = p_candidate_id;

    if not found then
      raise exception 'Candidate not found.';
    end if;

    if v_existing.student_id is distinct from v_student_id then
      raise exception 'You can only manage your own candidacy application.';
    end if;

    -- 109: the roster is final once the Application Stage has ended.
    -- This deliberately includes rows still in 'ongoingSubmission' —
    -- the Electoral Board closed Stage 1 with every position filled.
    if public.candidacy_stage_ended(v_existing.election_period_id) then
      raise exception 'The Candidacy Application Stage has ended. Applications can no longer be submitted or revised for this election.';
    end if;

    if v_existing.doc_eaf_front = false or v_existing.doc_eaf_back = false then
      raise exception 'EAF front and back photos must be uploaded before final submission.';
    end if;

    -- Another candidate already holds this position in this party.  Re-applying
    -- is only possible through reapply_party_candidacy_rpc (054), which
    -- re-checks that the slot is genuinely free.
    if v_existing.position_approval_status = 'presidentRejected' then
      raise exception 'Another candidate was approved for that position in your party. You can only re-apply if the position opens up again.';
    end if;

    update public.candidates
    set status = 'pending',
        doc_introductory_profile = true,
        -- Stamp the gate on first submission only.  A row that already carries
        -- 'presidentApproved' keeps it, so re-finalizing cannot undo a
        -- decision the President already made.
        position_approval_status = case
          when party_id is not null
               and position <> 'President'
               and position_approval_status = 'notRequired'
            then 'presidentApprovalRequired'
          else position_approval_status
        end
    where id = p_candidate_id;

    insert into public.audit_logs (actor_id, actor_name, actor_role, action, details, type)
    values (null, coalesce(v_existing.given_name, 'Student'), 'student',
            'Candidacy Application',
            'Submitted completed EAF — Pending officer review', 'info');

    select row_to_json(c)::jsonb into v_result
    from public.candidates c where id = p_candidate_id;
    return v_result;
  end if;

  if p_action = 'update' then
    if p_candidate_id is null then
      raise exception 'Candidate ID is required for update.';
    end if;

    select * into v_existing
    from public.candidates
    where id = p_candidate_id;

    if not found then
      raise exception 'Candidate not found.';
    end if;

    if v_existing.student_id is distinct from v_student_id then
      raise exception 'You can only manage your own candidacy application.';
    end if;

    -- 109: same gate as finalize — EAF photos and pictures are part of
    -- what "submitting" means, so they close with the stage too.
    if public.candidacy_stage_ended(v_existing.election_period_id) then
      raise exception 'The Candidacy Application Stage has ended. Applications can no longer be submitted or revised for this election.';
    end if;

    -- 111: persist the revised profile when the client supplies it.  The
    -- revise wizard revalidates everything on the client; the checks
    -- below mirror 'create' so a crafted request cannot blank a field.
    if p_candidate_data is not null then
      if nullif(p_candidate_data->>'surname', '') is null then
        raise exception 'Surname is required.';
      end if;
      if nullif(p_candidate_data->>'givenName', '') is null then
        raise exception 'Given name is required.';
      end if;
      if nullif(p_candidate_data->>'gradeLevel', '') is null then
        raise exception 'Grade level is required.';
      end if;
      if nullif(p_candidate_data->>'gender', '') is null then
        raise exception 'Gender is required.';
      end if;
      if nullif(p_candidate_data->>'email', '') is null then
        raise exception 'Email is required.';
      end if;
      if nullif(p_candidate_data->>'mobileNumber', '') is null then
        raise exception 'Mobile number is required.';
      end if;
      if nullif(p_candidate_data->>'homeAddress', '') is null then
        raise exception 'Home address is required.';
      end if;
      if (p_candidate_data->>'age')::int is null or (p_candidate_data->>'age')::int < 10 then
        raise exception 'Valid age is required.';
      end if;
      if nullif(p_candidate_data->>'dateOfBirth', '') is null then
        raise exception 'Date of birth is required.';
      end if;

      update public.candidates
      set surname = p_candidate_data->>'surname',
          given_name = p_candidate_data->>'givenName',
          middle_name = nullif(p_candidate_data->>'middleName', ''),
          extension_name = nullif(p_candidate_data->>'extensionName', ''),
          grade_level = p_candidate_data->>'gradeLevel',
          gender = p_candidate_data->>'gender',
          date_of_birth = (p_candidate_data->>'dateOfBirth')::date,
          age = (p_candidate_data->>'age')::int,
          email = p_candidate_data->>'email',
          mobile_number = p_candidate_data->>'mobileNumber',
          landline = nullif(p_candidate_data->>'landline', ''),
          home_address = p_candidate_data->>'homeAddress',
          home_address_province_code = nullif(p_candidate_data->>'provinceCode', ''),
          home_address_city_code = nullif(p_candidate_data->>'cityCode', ''),
          home_address_barangay_code = nullif(p_candidate_data->>'barangayCode', ''),
          parent_guardian_name = p_candidate_data->>'parentGuardianName',
          parent_guardian_contact = p_candidate_data->>'parentGuardianContact',
          leadership_profile = (p_candidate_data->>'leadershipProfile')::jsonb,
          -- 112: regenerating the EAF on a rejected row puts the application
          -- back into draft, so the revise flow continues from the EAF page
          -- after a reload instead of bouncing to the rejection screen.
          status = case when status = 'rejected' then 'ongoingSubmission' else status end
      where id = p_candidate_id;
    end if;

    update public.candidates
    set picture_url = coalesce(p_picture_url, picture_url),
        eaf_front_url = coalesce(p_eaf_front_url, eaf_front_url),
        eaf_back_url = coalesce(p_eaf_back_url, eaf_back_url),
        doc_eaf_front = case when p_eaf_front_url is not null then true else doc_eaf_front end,
        doc_eaf_back = case when p_eaf_back_url is not null then true else doc_eaf_back end
    where id = p_candidate_id;

    -- 141: the party's President may retint (or clear) its ballot color
    -- during a revision — the one party field a revision may still touch,
    -- since 111/124 keep the party name and position locked.  Gated to a
    -- President candidacy so a member revising their profile cannot
    -- recolor the slate.  The key-presence test (jsonb ?) rather than a
    -- value test is what lets the client clear the color: partyColor
    -- sent as JSON null lands here with ->>'partyColor' = NULL and
    -- nullif writes NULL, restoring the automatic palette color.
    if p_candidate_data ? 'partyColor'
       and v_existing.party_id is not null
       and v_existing.position = 'President' then
      if p_candidate_data->>'partyColor' is not null
         and p_candidate_data->>'partyColor' !~ '^#[0-9A-Fa-f]{6}$' then
        raise exception 'Party color must be a 6-digit hex color like #1D4ED8.';
      end if;
      update public.parties
      set color = nullif(p_candidate_data->>'partyColor', '')
      where id = v_existing.party_id;
    end if;

    insert into public.audit_logs (actor_id, actor_name, actor_role, action, details, type)
    values (null, coalesce(v_existing.given_name, 'Student'), 'student',
            'EAF Uploaded', 'Uploaded EAF images for candidacy', 'info');

    select row_to_json(c)::jsonb into v_result
    from public.candidates c where id = p_candidate_id;
    return v_result;
  end if;

  if p_action != 'create' then
    raise exception 'Action must be create, update, or finalize.';
  end if;

  if p_candidate_data is null then
    raise exception 'Candidate data is required for creation.';
  end if;

  -- 058: the Candidate Application Period is now a real database gate.
  -- Resolving through candidacy_election_period_id() both picks the
  -- right period and refuses outright when no window is open.
  v_election_id := public.candidacy_election_period_id();

  if v_election_id is null then
    raise exception 'The Candidate Application Period is closed. Applications are not being accepted right now.';
  end if;

  if exists (
    select 1 from public.candidates
    where student_id = v_student_id
      and election_period_id = v_election_id
      and rejection_tier = 'high'
  ) then
    raise exception 'You are disqualified from running in this election period due to: high-tier rejection. Please contact the Commissioner of Grievance.';
  end if;

  if nullif(p_candidate_data->>'surname', '') is null then
    raise exception 'Surname is required.';
  end if;
  if nullif(p_candidate_data->>'givenName', '') is null then
    raise exception 'Given name is required.';
  end if;
  if nullif(p_candidate_data->>'gradeLevel', '') is null then
    raise exception 'Grade level is required.';
  end if;
  if nullif(p_candidate_data->>'position', '') is null then
    raise exception 'Position is required.';
  end if;
  if nullif(p_candidate_data->>'gender', '') is null then
    raise exception 'Gender is required.';
  end if;
  if nullif(p_candidate_data->>'email', '') is null then
    raise exception 'Email is required.';
  end if;
  if nullif(p_candidate_data->>'mobileNumber', '') is null then
    raise exception 'Mobile number is required.';
  end if;
  if nullif(p_candidate_data->>'homeAddress', '') is null then
    raise exception 'Home address is required.';
  end if;
  if (p_candidate_data->>'age')::int is null or (p_candidate_data->>'age')::int < 10 then
    raise exception 'Valid age is required.';
  end if;
  if nullif(p_candidate_data->>'status', '') is null
     or p_candidate_data->>'status' not in ('ongoingSubmission', 'pending') then
    raise exception 'Invalid status.';
  end if;

  if (p_candidate_data->>'position') like '%Representative'
     and (p_candidate_data->>'position') <> ((p_candidate_data->>'gradeLevel') || ' Representative') then
    raise exception 'Grade-level mismatch: % students can only apply for % Representative.', p_candidate_data->>'gradeLevel', p_candidate_data->>'gradeLevel';
  end if;

  -- 124: each executive office is gated to specific grades — President and
  -- Vice President to Grade 11-12 (which also keeps party creation SHS-only,
  -- because a party is founded by running for its President), Secretary and
  -- Treasurer to Grade 10, and Auditor / PIO / Protocol Officer to Grade 8-9.
  -- Grade 7 holds no executive office — its roster is the Grade 7
  -- Representative seat alone, already gated by the rule above.  Grade
  -- Representative seats keep the one-grade rule checked above.
  if (p_candidate_data->>'position') in ('President', 'Vice President') then
    if (p_candidate_data->>'gradeLevel') not in ('Grade 11', 'Grade 12') then
      raise exception 'President and Vice President are only open to Grade 11-12 (SHS) students.';
    end if;
  elsif (p_candidate_data->>'position') in ('Secretary', 'Treasurer') then
    if (p_candidate_data->>'gradeLevel') <> 'Grade 10' then
      raise exception 'Secretary and Treasurer are only open to Grade 10 students.';
    end if;
  elsif (p_candidate_data->>'position') in ('Auditor', 'PIO', 'Protocol Officer') then
    if (p_candidate_data->>'gradeLevel') not in ('Grade 8', 'Grade 9') then
      raise exception 'Auditor, PIO and Protocol Officer are only open to Grade 8-9 students.';
    end if;
  end if;

  -- 141: a chosen party color must be a 6-digit hex like #1D4ED8.  The
  -- parties_color_hex_format constraint backstops this, but validating
  -- here gives the student a readable error instead of a raw constraint
  -- violation.  Independent applicants and party joiners may carry the
  -- field harmlessly — only the new-party INSERT below ever writes it.
  if nullif(p_candidate_data->>'partyColor', '') is not null
     and p_candidate_data->>'partyColor' !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception 'Party color must be a 6-digit hex color like #1D4ED8.';
  end if;

  v_new_id := gen_random_uuid();

  -- The "register a new party" path: a President applicant creates the row
  -- for this period, anyone joining an existing slate reuses it.  Only a
  -- President may bring a new party into being; a non-President naming a
  -- party that does not exist yet would field a slate nobody presides over.
  if nullif(p_candidate_data->>'partyAffiliation', '') is not null then
    v_party_id := null;

    select id into v_party_id
    from public.parties
    where election_period_id = v_election_id
      and name = p_candidate_data->>'partyAffiliation'
    limit 1;

    if v_party_id is null then
      if p_candidate_data->>'position' <> 'President' then
        raise exception 'You can only create a new party by running for President. Join an existing party instead.';
      end if;

      -- Two Presidents can pick the same name at once; the loser adopts the
      -- winner's row rather than failing the whole application.
      begin
        insert into public.parties (name, election_period_id, color)
        values (
          p_candidate_data->>'partyAffiliation',
          v_election_id,
          -- 141: the founding President's chosen ballot color.  A joiner
          -- never reaches this INSERT, so only a President can set it.
          nullif(p_candidate_data->>'partyColor', '')
        )
        returning id into v_party_id;
      exception when unique_violation then
        select id into v_party_id
        from public.parties
        where election_period_id = v_election_id
          and name = p_candidate_data->>'partyAffiliation'
        limit 1;
      end;
    else
      -- Joining an existing slate is only legitimate once that slate has an
      -- APPROVED PRESIDENT.  The Apply page already hides such parties from
      -- the picker, but the picker is a convenience, not a rule: without this
      -- check a crafted request could seat somebody under a party that nobody
      -- presides over, and 054's approval board has no President to drive it.
      -- A President applicant is exempt — running for President is how a slate
      -- gets one in the first place.
      if p_candidate_data->>'position' <> 'President'
         and not exists (
           select 1
           from public.candidates c
           where c.party_id = v_party_id
             and c.position = 'President'
             and c.status = 'approved'
         )
      then
        raise exception 'You can only join a party that already has an approved President.';
      end if;
    end if;

    -- president_student_id is deliberately NOT set here.  It mirrors the
    -- screening-approved President (see the backfill in Section 2 and
    -- 054), so claiming it at application time would publish a president
    -- the Screening Office has not accepted.
  end if;

  select first_name, last_name into v_student
  from public.students where id = v_student_id;

  insert into public.candidates (
    id, student_id, election_period_id, surname, given_name, middle_name,
    extension_name, grade_level, position, party_id, gender, date_of_birth,
    age, email, mobile_number, landline, home_address, parent_guardian_name,
    parent_guardian_contact, picture_url, doc_application_form,
    doc_introductory_profile, doc_eaf_front, doc_eaf_back,
    home_address_province_code, home_address_city_code, home_address_barangay_code,
    position_approval_status, leadership_profile, status, submitted_at
  ) values (
    v_new_id, v_student_id, v_election_id,
    p_candidate_data->>'surname', p_candidate_data->>'givenName',
    nullif(p_candidate_data->>'middleName', ''),
    nullif(p_candidate_data->>'extensionName', ''),
    p_candidate_data->>'gradeLevel', p_candidate_data->>'position',
    v_party_id, p_candidate_data->>'gender',
    (p_candidate_data->>'dateOfBirth')::date, (p_candidate_data->>'age')::int,
    p_candidate_data->>'email', p_candidate_data->>'mobileNumber',
    nullif(p_candidate_data->>'landline', ''),
    p_candidate_data->>'homeAddress',
    p_candidate_data->>'parentGuardianName',
    p_candidate_data->>'parentGuardianContact',
    p_picture_url, true, false, false, false,
    -- 111: the PSGC codes behind the address dropdowns, so a later edit
    -- can restore them instead of forcing a re-pick.
    nullif(p_candidate_data->>'provinceCode', ''),
    nullif(p_candidate_data->>'cityCode', ''),
    nullif(p_candidate_data->>'barangayCode', ''),
    -- Derived, never taken from p_candidate_data.
    case
      when v_party_id is not null and p_candidate_data->>'position' <> 'President'
        then 'presidentApprovalRequired'
      else 'notRequired'
    end,
    (p_candidate_data->>'leadershipProfile')::jsonb,
    p_candidate_data->>'status', now()
  );

  insert into public.audit_logs (actor_id, actor_name, actor_role, action, details, type)
  values (
    null,
    coalesce(v_student.first_name || ' ' || v_student.last_name, p_candidate_data->>'givenName'),
    'student',
    'EAF Generated',
    'Generated EAF for ' || (p_candidate_data->>'position') || ' — Ongoing Submission',
    'info'
  );

  select row_to_json(c)::jsonb into v_result
  from public.candidates c where id = v_new_id;
  return v_result;
end;
$$;

-- Grant posture copied from 044/052/058/077/109/111/112/124: the custom session spine
-- means the platform role is ALWAYS anon, so anon gets EXECUTE and the real
-- gate is the in-body session/role check.
revoke all on function public.submit_candidacy_rpc(text, jsonb, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_candidacy_rpc(text, jsonb, uuid, text, text, text) to anon;

commit;
