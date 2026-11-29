-- =====================================================================
-- 144_candidate_withdrawal.sql
-- AGENTS.md: DB changes ship as numbered migration files; the USER
-- applies them in Supabase.  Idempotent and safe to re-run.
--
-- WHAT — student-initiated candidacy withdrawal.
--
--   A student whose candidacy is 'pending' (submitted, awaiting Screening)
--   or 'approved' may WITHDRAW it themselves, stating a reason made of a
--   short Title plus a Description.  The window runs from Stage 1 up to —
--   but not past — the Publish & Proclaim step of Stage 5
--   (results_published / proclaimed block it; 'completed'/'cancelled'
--   periods have no live roster left to withdraw from).
--
--   The two stage regimes behave differently downstream:
--
--   * Withdrawn while the period was still at 'application' (Stage 1):
--     a CLEAN withdrawal.  The roster was not final yet, so the candidate
--     simply disappears from every Stage 5 surface — the Electoral Board
--     never sees them.  Screening still reads the reason on the
--     candidates tab.  This split is recorded per-row in
--     candidates.withdrawn_stage (the period's lifecycle_stage at the
--     moment of withdrawal), NOT recomputed later from timestamps.
--
--   * Withdrawn at 'campaign' or later (Stage 2 through Stage 5, before
--     publish+proclaim): the candidate was on the final roster, so at
--     Stage 5 they surface as a WITHDRAWN candidate — excluded from every
--     tally (status leaves 'approved', which all tally/snapshot filters
--     already require), unpickable in the ProclamationDialog like a
--     disqualified candidate, listed BELOW the disqualified block, with
--     the reason Title clickable to reveal the Description.  In the
--     PUBLISHED results only the Title is shown — the Description never
--     leaves the live row / Screening surface, enforced by what the
--     snapshot table stores.
--
--   * Withdrawal is FINAL for the period.  A trigger guards candidates:
--     a student with a withdrawn row in a period can neither get a new
--     candidacy row nor resurrect the withdrawn one, on every write path
--     (mirrors 057's guard_party_approval_before_finalize trigger style —
--     a trigger covers all RPC revisions at once instead of re-issuing
--     each body).
--
-- SECTIONS
--   1. candidates.status check widened with 'withdrawn'.
--   2. candidates withdrawal columns (+ the withdrawn_stage check).
--   3. notifications_type_check widened with 'candidacy_withdrawn'
--      (062's list verbatim plus the new type — widening only, so every
--      row already in the table stays valid).
--   4. withdraw_candidacy_rpc(p_reason_title, p_reason_details) — the
--      student entry point; session-spine actor like submit_candidacy_rpc
--      (141), stage-gated, trim/length/junk validated server-side,
--      audited (the audit_candidate_status trigger logs the status change
--      automatically) and notifying the Chief + Screening commissioners
--      in-app (088's adminprofiles pattern).
--   5. Finality triggers on candidates (INSERT + UPDATE guards).
--   6. past_election_withdrawn_candidates — the public snapshot: name,
--      position, party, picture and the reason TITLE only (the
--      Description never enters a public table), populated by the archive
--      writer for candidates whose withdrawn_stage is past Stage 1.
--   7. archive_election_results_internal — 065's body re-issued with the
--      withdrawn snapshot section (delete-then-insert stays idempotent).
--   8. get_past_election_results_rpc — 065's body re-issued, now carrying
--      'withdrawnCandidates' in its JSON (Official Results page, Student
--      official results and Past election detail all read this one RPC).
-- =====================================================================

begin;

set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- SECTION 1 — candidates.status gains 'withdrawn'
-- ---------------------------------------------------------------------
alter table public.candidates drop constraint if exists candidates_status_check;

alter table public.candidates add constraint candidates_status_check
  check (status in ('ongoingSubmission', 'pending', 'approved', 'rejected', 'withdrawn'));

-- ---------------------------------------------------------------------
-- SECTION 2 — the withdrawal record on the live row
--   withdrawal_reason  = the short Title (public-facing — it is the only
--                        part the snapshot/published results carry).
--   withdrawal_details = the longer Description (Screening + the Stage 5
--                        modal disclosure only).
--   withdrawn_stage    = the period's lifecycle_stage at withdrawal —
--                        'application' means the clean Stage 1 removal;
--                        anything later surfaces at Stage 5.
-- ---------------------------------------------------------------------
alter table public.candidates
  add column if not exists withdrawal_reason text,
  add column if not exists withdrawal_details text,
  add column if not exists withdrawn_at timestamptz,
  add column if not exists withdrawn_stage text;

alter table public.candidates drop constraint if exists candidates_withdrawn_stage_check;

alter table public.candidates add constraint candidates_withdrawn_stage_check
  check (withdrawn_stage is null or withdrawn_stage in (
    'application', 'campaign', 'fingerprint_registration', 'voting',
    'results', 'completed', 'cancelled'
  ));

create index if not exists idx_candidates_withdrawn_live
  on public.candidates (election_period_id, status)
  where status = 'withdrawn';

-- ---------------------------------------------------------------------
-- SECTION 3 — notifications_type_check widened (062's list + new type)
-- ---------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_type_check;

alter table public.notifications
  add constraint notifications_type_check
  check (type in (
    'candidacy_pending',
    'candidacy_approved',
    'candidacy_rejected',
    'candidacy_withdrawn',
    'official_list_posted',
    'nomination_received',
    'nomination_status_changed',
    'party_membership_request',
    'party_membership_approved',
    'party_membership_rejected',
    'student_registered',
    'student_approved',
    'student_rejected',
    'complaint_filed',
    'complaint_resolved',
    'election_opened',
    'election_closed',
    'results_published',
    'submitted_to_chief',
    'admin_notification',
    'rules_discussion_meeting',
    'fingerprint_registration'
  ));

-- ---------------------------------------------------------------------
-- SECTION 4 — withdraw_candidacy_rpc
--   Session-spine actor (044/141): the raw token resolves the student;
--   the platform role is always anon, so anon holds EXECUTE and the body
--   is the real gate.
-- ---------------------------------------------------------------------
create or replace function public.withdraw_candidacy_rpc(
  p_reason_title text,
  p_reason_details text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_actor_id uuid;
  v_student_id uuid;
  v_election_id uuid;
  v_period record;
  v_candidate record;
  v_title text;
  v_details text;
  v_full_name text;
  v_result jsonb;
begin
  v_actor_id := public.current_session_user_id();
  if v_actor_id is null then
    raise exception 'Authentication required — withdrawal must come from a signed-in user.';
  end if;
  if public.current_app_role() <> 'student' then
    raise exception 'Only students can withdraw their own candidacy.';
  end if;
  v_student_id := v_actor_id;

  -- The reason: trim, require, junk-guard and cap server-side.  The Apply
  -- page validates with the shared wordCount guard before calling; these
  -- checks are the backstop so a crafted request cannot file an empty or
  -- punctuation-only reason ("." / spaces carry no words — VALID-01).
  v_title := btrim(coalesce(p_reason_title, ''));
  v_details := btrim(coalesce(p_reason_details, ''));

  if v_title = '' then
    raise exception 'Reason title is required.';
  end if;
  if v_title !~ '\w' then
    raise exception 'Reason title must contain actual words — punctuation and spaces alone are not allowed.';
  end if;
  if length(v_title) > 150 then
    raise exception 'Reason title must be 150 characters or fewer.';
  end if;

  if v_details = '' then
    raise exception 'Reason description is required.';
  end if;
  if v_details !~ '\w' then
    raise exception 'Reason description must contain actual words — punctuation and spaces alone are not allowed.';
  end if;
  if length(v_details) > 2000 then
    raise exception 'Reason description must be 2000 characters or fewer.';
  end if;

  -- The current period (131: neither retired stage resolves as current).
  v_election_id := public.current_election_period_id();
  if v_election_id is null then
    raise exception 'No election period is active right now.';
  end if;

  select * into v_period
  from public.election_periods
  where id = v_election_id;

  -- The withdrawal window: Stage 1 through Stage 5, closing exactly at the
  -- Publish & Proclaim step.  A published or proclaimed election's outcome
  -- is official — past that the roster can no longer change hands.
  if v_period.lifecycle_stage in ('completed', 'cancelled')
     or coalesce(v_period.results_published, false)
     or coalesce(v_period.proclaimed, false) then
    raise exception 'The election results have been published — candidacies can no longer be withdrawn.';
  end if;

  -- The student's own live candidacy for this period.  Drafts
  -- ('ongoingSubmission') were never submitted, so there is nothing to
  -- withdraw — and rejected rows already have their own flow.
  select * into v_candidate
  from public.candidates
  where student_id = v_student_id
    and election_period_id = v_election_id;

  if not found then
    raise exception 'You do not have a candidacy application in this election period.';
  end if;
  if v_candidate.status not in ('pending', 'approved') then
    if v_candidate.status = 'withdrawn' then
      raise exception 'Your candidacy has already been withdrawn for this election period.';
    end if;
    raise exception 'Only a submitted or approved candidacy can be withdrawn.';
  end if;

  v_full_name := btrim(concat_ws(' ', v_candidate.given_name, v_candidate.middle_name,
                                 v_candidate.surname, v_candidate.extension_name));

  update public.candidates
     set status = 'withdrawn',
         withdrawal_reason = v_title,
         withdrawal_details = v_details,
         withdrawn_at = now(),
         withdrawn_stage = coalesce(v_period.lifecycle_stage, 'application')
   where id = v_candidate.id;

  -- The audit_candidate_status trigger (001) records the status change
  -- automatically; this row tells the WHY in the log's own words.
  insert into public.audit_logs (actor_id, actor_name, actor_role, action, details, type)
  values (
    null,
    coalesce(v_full_name, 'Student'),
    'student',
    'Candidacy Withdrawn',
    'Withdrew candidacy for ' || v_candidate.position || ' during the '
      || coalesce(v_period.lifecycle_stage, 'application') || ' stage. Reason: ' || v_title,
    'warning'
  );

  -- In-app notice to the Chief and the Screening & Validation commissioners
  -- (088's adminprofiles pattern).  They read the full Title + Description
  -- on the candidates tab; the Electoral Board is NOT notified here — a
  -- Stage-2+ withdrawal only surfaces to them in the Stage 5 proclamation.
  insert into public.notifications (user_id, role, type, title, message, link)
  select
    a.id,
    'admin',
    'candidacy_withdrawn',
    'Candidacy Withdrawn',
    v_full_name || ' withdrew their candidacy for ' || v_candidate.position
      || '. Reason: ' || v_title,
    '/admin/candidates?filter=withdrawn'
  from public.adminprofiles a
  where a.status = 'active'
    and a.commissioner_role in ('chief', 'screening_validation');

  select row_to_json(c)::jsonb into v_result
  from public.candidates c where id = v_candidate.id;
  return v_result;
end;
$$;

revoke all on function public.withdraw_candidacy_rpc(text, text) from public, anon, authenticated;
grant execute on function public.withdraw_candidacy_rpc(text, text) to anon;

-- ---------------------------------------------------------------------
-- SECTION 5 — finality triggers
--   Withdrawal is final for the period, on every write path: no new
--   candidacy row may be created alongside a withdrawn one, and a
--   withdrawn row may never leave 'withdrawn' (submit_candidacy_rpc's
--   'update' path re-opens rejected rows — it must never re-open a
--   withdrawn one, and 'finalize' must never stamp one back to 'pending').
-- ---------------------------------------------------------------------
create or replace function public.guard_withdrawn_candidacy_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if exists (
    select 1
      from public.candidates c
     where c.student_id = new.student_id
       and c.election_period_id = new.election_period_id
       and c.status = 'withdrawn'
       and c.id <> new.id
  ) then
    raise exception 'You have withdrawn your candidacy for this election period. Withdrawal is final — you can no longer apply.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_withdrawn_candidacy_insert on public.candidates;
create trigger trg_guard_withdrawn_candidacy_insert
  before insert on public.candidates
  for each row execute function public.guard_withdrawn_candidacy_insert();

create or replace function public.guard_withdrawn_candidacy_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if old.status = 'withdrawn' and new.status <> 'withdrawn' then
    raise exception 'This candidacy has been withdrawn and can no longer be changed.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_withdrawn_candidacy_update on public.candidates;
create trigger trg_guard_withdrawn_candidacy_update
  before update on public.candidates
  for each row execute function public.guard_withdrawn_candidacy_update();

-- ---------------------------------------------------------------------
-- SECTION 6 — past_election_withdrawn_candidates (the public snapshot)
--   Mirrors 064's independence rules: denormalized names only, FK to the
--   retained period, public read.  withdrawal_reason (the TITLE) is the
--   only reason field here — the Description never enters a public
--   table, which is exactly why published results can only ever show
--   the title.
-- ---------------------------------------------------------------------
create table if not exists public.past_election_withdrawn_candidates (
  id uuid primary key default gen_random_uuid(),
  election_period_id uuid not null references public.election_periods(id) on delete restrict,
  position text not null,
  candidate_name text not null,
  grade_level text,
  party_name text,
  picture_url text,
  withdrawal_reason text not null,
  withdrawn_at timestamptz,
  withdrawn_stage text,
  snapshot_at timestamptz not null default now()
);

create index if not exists past_election_withdrawn_candidates_period_idx
  on public.past_election_withdrawn_candidates (election_period_id);

alter table public.past_election_withdrawn_candidates enable row level security;

drop policy if exists past_election_withdrawn_candidates_public_read on public.past_election_withdrawn_candidates;
create policy past_election_withdrawn_candidates_public_read
  on public.past_election_withdrawn_candidates for select using (true);

revoke insert, update, delete on table public.past_election_withdrawn_candidates from public, anon, authenticated;
grant select on table public.past_election_withdrawn_candidates to anon, authenticated;

-- ---------------------------------------------------------------------
-- SECTION 7 — archive_election_results_internal: 065's body re-issued,
--   plus the withdrawn snapshot.  Stage-1 withdrawals
--   (withdrawn_stage = 'application') are deliberately NOT frozen — a
--   clean withdrawal never surfaces at Stage 5, past or present.
-- ---------------------------------------------------------------------
create or replace function public.archive_election_results_internal(
  p_election_period_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_proclaimed_ids uuid[] := '{}'::uuid[];
begin
  if p_election_period_id is null then
    raise exception 'Election period is required.';
  end if;

  if not exists (
    select 1 from public.election_periods e where e.id = p_election_period_id
  ) then
    raise exception 'Election period not found.';
  end if;

  -- Proclaimed winners come from the proclamations ledger, which is optional
  -- in this deployment and therefore cannot be named in a static query.  The
  -- relation AND its columns are checked, matching 052/053 tolerance.
  if to_regclass('public.proclamations') is not null
     and (
       select count(*) = 2
       from information_schema.columns col
       where col.table_schema = 'public'
         and col.table_name = 'proclamations'
         and col.column_name in ('candidate_id', 'election_period_id')
     ) then
    execute
      'select coalesce(array_agg(pr.candidate_id::uuid), ''{}''::uuid[])
         from public.proclamations pr
        where pr.election_period_id = $1
          and pr.candidate_id is not null'
    into v_proclaimed_ids
    using p_election_period_id;
  end if;

  -- Replace, never accumulate: a re-run has to be idempotent.
  delete from public.past_election_candidates where election_period_id = p_election_period_id;
  delete from public.past_election_positions  where election_period_id = p_election_period_id;
  delete from public.past_election_periods    where election_period_id = p_election_period_id;
  delete from public.past_parties             where election_period_id = p_election_period_id;
  delete from public.past_election_withdrawn_candidates where election_period_id = p_election_period_id;

  insert into public.past_election_candidates (
    election_period_id,
    position,
    candidate_name,
    grade_level,
    party_name,
    picture_url,
    votes,
    total_votes,
    is_winner,
    proclaimed_winner
  )
  select
    p_election_period_id,
    r.position,
    r.candidate_name,
    r.grade_level,
    r.party_name,
    r.picture_url,
    r.votes,
    r.race_total,
    (r.votes > 0 and r.votes = r.top_votes),
    (r.candidate_id = any(v_proclaimed_ids))
  from (
    select
      ct.*,
      max(ct.votes) over (partition by ct.position) as top_votes,
      sum(ct.votes) over (partition by ct.position) as race_total
    from (
      select
        c.id as candidate_id,
        c.position,
        btrim(concat_ws(' ', c.given_name, c.middle_name, c.surname, c.extension_name)) as candidate_name,
        c.grade_level,
        c.picture_url,
        p.name as party_name,
        coalesce(t.votes, 0)::integer as votes
      from public.candidates c
      left join public.parties p on p.id = c.party_id
      left join lateral (
        select count(*)::integer as votes
        from public.votes v
        where v.candidate_id = c.id
      ) t on true
      where c.election_period_id = p_election_period_id
        and c.status = 'approved'
    ) ct
  ) r;

  -- 144: withdrawers that were on the final roster (campaign or later) are
  -- frozen beside the tally with their reason TITLE — never the Description.
  insert into public.past_election_withdrawn_candidates (
    election_period_id,
    position,
    candidate_name,
    grade_level,
    party_name,
    picture_url,
    withdrawal_reason,
    withdrawn_at,
    withdrawn_stage
  )
  select
    p_election_period_id,
    c.position,
    btrim(concat_ws(' ', c.given_name, c.middle_name, c.surname, c.extension_name)),
    c.grade_level,
    p.name,
    c.picture_url,
    c.withdrawal_reason,
    c.withdrawn_at,
    c.withdrawn_stage
  from public.candidates c
  left join public.parties p on p.id = c.party_id
  where c.election_period_id = p_election_period_id
    and c.status = 'withdrawn'
    and coalesce(c.withdrawn_stage, 'application') <> 'application'
    and c.withdrawal_reason is not null;

  insert into public.past_election_positions (
    election_period_id,
    position,
    votes_cast,
    abstentions
  )
  select distinct on (b.position)
    p_election_period_id,
    b.position,
    (sum(b.votes) over (partition by b.position))::integer,
    (
      select count(*)::integer
      from public.votes v
      where v.election_period_id = p_election_period_id
        and v."position" = b.position
        and v.abstained is true
    )
  from (
    select
      c.position,
      coalesce(t.votes, 0)::integer as votes
    from public.candidates c
    left join lateral (
      select count(*)::integer as votes
      from public.votes v
      where v.candidate_id = c.id
    ) t on true
    where c.election_period_id = p_election_period_id
      and c.status = 'approved'
  ) b
  order by b.position, b.votes desc;

  insert into public.past_election_periods (
    election_period_id,
    positions_contested,
    approved_candidates,
    votes_cast,
    abstentions,
    total_ballots
  )
  select
    p_election_period_id,
    (
      select count(distinct c.position)::integer
      from public.candidates c
      where c.election_period_id = p_election_period_id
        and c.status = 'approved'
    ),
    (
      select count(*)::integer
      from public.candidates c
      where c.election_period_id = p_election_period_id
        and c.status = 'approved'
    ),
    (
      select count(*)::integer
      from public.votes v
      where v.election_period_id = p_election_period_id
        and v.abstained is not true
    ),
    (
      select count(*)::integer
      from public.votes v
      where v.election_period_id = p_election_period_id
        and v.abstained is true
    ),
    (
      select count(*)::integer
      from public.votes v
      where v.election_period_id = p_election_period_id
    );

  -- past_parties is derived from the candidates just frozen, so the party
  -- list and the per-candidate party_name can never disagree.
  insert into public.past_parties (election_period_id, party_name)
  select distinct
    pc.election_period_id,
    pc.party_name
  from public.past_election_candidates pc
  where pc.election_period_id = p_election_period_id
    and pc.party_name is not null
    and btrim(pc.party_name) <> '';
end;
$$;

revoke all on function public.archive_election_results_internal(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- SECTION 8 — get_past_election_results_rpc: 065's body re-issued, now
--   carrying 'withdrawnCandidates' (reason TITLE only) in its JSON.
-- ---------------------------------------------------------------------
create or replace function public.get_past_election_results_rpc(
  p_election_period_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_election record;
  v_positions jsonb;
  v_totals jsonb;
  v_result jsonb;
  v_proclaimed_ids uuid[] := '{}'::uuid[];
  v_use_snapshot boolean := false;
begin
  if p_election_period_id is null then
    raise exception 'Election period is required.';
  end if;

  select
    e.id,
    e.school_year,
    e.election_date,
    e.end_date,
    e.venue,
    e.voting_method,
    e.proclaimed,
    e.proclaimed_at
  into v_election
  from public.election_periods e
  where e.id = p_election_period_id
    and e.is_active = false
    and (
      e.results_published = true
      or exists (
        select 1 from public.past_election_periods pep
        where pep.election_period_id = p_election_period_id
      )
    );

  if not found then
    raise exception 'No published results are available for that election.';
  end if;

  v_use_snapshot := exists (
    select 1 from public.past_election_periods pep
    where pep.election_period_id = p_election_period_id
  );

  if v_use_snapshot then
    select jsonb_build_object(
             'positionsContested', pep.positions_contested,
             'approvedCandidates', pep.approved_candidates,
             'votesCast', pep.votes_cast,
             'abstentions', pep.abstentions,
             'totalBallots', pep.total_ballots
           )
      into v_totals
      from public.past_election_periods pep
     where pep.election_period_id = p_election_period_id;

    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'position', ps.position,
                 'votesCast', ps.votes_cast,
                 'abstentions', ps.abstentions,
                 'candidates', coalesce(
                   (
                     select jsonb_agg(
                       jsonb_build_object(
                         'name', pc.candidate_name,
                         'gradeLevel', pc.grade_level,
                         'partyName', pc.party_name,
                         'votes', pc.votes,
                         'totalVotes', pc.total_votes,
                         'picture', pc.picture_url,
                         'isWinner', pc.is_winner,
                         'proclaimedWinner', pc.proclaimed_winner
                       )
                       order by pc.votes desc, pc.candidate_name asc
                     )
                     from public.past_election_candidates pc
                     where pc.election_period_id = ps.election_period_id
                       and pc.position = ps.position
                   ),
                   '[]'::jsonb
                 )
               )
               order by ps.position
             ),
             '[]'::jsonb
           )
      into v_positions
      from public.past_election_positions ps
     where ps.election_period_id = p_election_period_id;
  else
    -- Proclaimed winners come from the proclamations ledger.  That table is
    -- optional in this deployment, so it cannot be named in a static query: a
    -- missing relation is a parse-time failure, and there is no way to write
    -- "FROM proclamations, if it exists".  This is the one place dynamic SQL is
    -- actually required, and it stays tiny — read the ids, hand them back to the
    -- static query below as an array.
    if to_regclass('public.proclamations') is not null
       and (
         select count(*) = 2
         from information_schema.columns col
         where col.table_schema = 'public'
           and col.table_name = 'proclamations'
           and col.column_name in ('candidate_id', 'election_period_id')
       ) then
      execute
        'select coalesce(array_agg(pr.candidate_id::uuid), ''{}''::uuid[])
           from public.proclamations pr
          where pr.election_period_id = $1
            and pr.candidate_id is not null'
      into v_proclaimed_ids
      using p_election_period_id;
    end if;

    with candidate_tallies as (
      select
        c.id as candidate_id,
        c.position,
        c.given_name,
        c.middle_name,
        c.surname,
        c.extension_name,
        c.grade_level,
        c.picture_url,
        p.name as party_name,
        coalesce(t.votes, 0)::bigint as votes
      from public.candidates c
      left join public.parties p on p.id = c.party_id
      left join lateral (
        select count(*)::bigint as votes
        from public.votes v
        where v.candidate_id = c.id
      ) t on true
      where c.election_period_id = p_election_period_id
        and c.status = 'approved'
    ),
    top_votes as (
      select ct.position, max(ct.votes) as votes
      from candidate_tallies ct
      group by ct.position
    ),
    position_totals as (
      select
        ct.position,
        sum(ct.votes)::bigint as votes_cast,
        (
          select count(*)::bigint
          from public.votes v
          where v.election_period_id = p_election_period_id
            and v."position" = ct.position
            and v.abstained is true
        ) as abstentions
      from candidate_tallies ct
      group by ct.position
    ),
    position_json as (
      select
        pj.position,
        pj.votes_cast,
        pj.abstentions,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'name', btrim(concat_ws(' ', ct.given_name, ct.middle_name, ct.surname, ct.extension_name)),
                'gradeLevel', ct.grade_level,
                'partyName', ct.party_name,
                'votes', ct.votes,
                'totalVotes', pj.votes_cast,
                'picture', ct.picture_url,
                'isWinner', coalesce(ct.votes > 0 and tv.votes = ct.votes, false),
                'proclaimedWinner', ct.candidate_id = any(v_proclaimed_ids)
              )
              order by ct.votes desc, ct.surname asc, ct.given_name asc
            )
            from candidate_tallies ct
            left join top_votes tv
              on tv.position = ct.position
            where ct.position = pj.position
          ),
          '[]'::jsonb
        ) as candidates
      from position_totals pj
    )
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'position', pj.position,
                 'votesCast', pj.votes_cast,
                 'abstentions', pj.abstentions,
                 'candidates', pj.candidates
               )
               order by pj.position
             ),
             '[]'::jsonb
           )
    into v_positions
    from position_json pj;

    select jsonb_build_object(
      'positionsContested', (
        select count(distinct c.position)
        from public.candidates c
        where c.election_period_id = p_election_period_id
          and c.status = 'approved'
      ),
      'approvedCandidates', (
        select count(*)
        from public.candidates c
        where c.election_period_id = p_election_period_id
          and c.status = 'approved'
      ),
      'votesCast', (
        select count(*)
        from public.votes v
        where v.election_period_id = p_election_period_id
          and v.abstained is not true
      ),
      'abstentions', (
        select count(*)
        from public.votes v
        where v.election_period_id = p_election_period_id
          and v.abstained is true
      ),
      'totalBallots', (
        select count(*)
        from public.votes v
        where v.election_period_id = p_election_period_id
      )
    )
    into v_totals;
  end if;

  -- 144: withdrawers from the final roster, reason TITLE only.  The live
  -- fallback reads the same fields the snapshot freezes; when neither the
  -- snapshot nor any withdrawn row exists the list is simply empty.
  v_result := jsonb_build_object(
    'election', jsonb_build_object(
      'id', v_election.id,
      'schoolYear', v_election.school_year,
      'electionDate', v_election.election_date,
      'endDate', v_election.end_date,
      'venue', v_election.venue,
      'votingMethod', v_election.voting_method,
      'proclaimed', v_election.proclaimed,
      'proclaimedAt', v_election.proclaimed_at
    ),
    'totals', coalesce(
      v_totals,
      jsonb_build_object(
        'positionsContested', 0,
        'approvedCandidates', 0,
        'votesCast', 0,
        'abstentions', 0,
        'totalBallots', 0
      )
    ),
    'positions', coalesce(v_positions, '[]'::jsonb),
    'withdrawnCandidates', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'position', pwc.position,
                 'name', pwc.candidate_name,
                 'gradeLevel', pwc.grade_level,
                 'partyName', pwc.party_name,
                 'picture', pwc.picture_url,
                 'reasonTitle', pwc.withdrawal_reason,
                 'withdrawnAt', pwc.withdrawn_at,
                 'withdrawnStage', pwc.withdrawn_stage
               )
               order by pwc.position asc, pwc.candidate_name asc
             )
      from public.past_election_withdrawn_candidates pwc
      where pwc.election_period_id = p_election_period_id
    ), '[]'::jsonb)
  );

  return v_result;
end;
$$;

revoke all on function public.get_past_election_results_rpc(uuid) from public, anon, authenticated;
grant execute on function public.get_past_election_results_rpc(uuid) to anon, authenticated;

commit;
