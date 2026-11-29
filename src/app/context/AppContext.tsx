import React, { createContext, useContext, useEffect, useMemo, useState, useCallback, ReactNode } from "react";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import {
  fetchSupabaseState,
  getCurrentProfileRpc,
  insertAuditLog,
  syncComplaints,
  syncElectionPeriod,
  syncStudents,
} from "../lib/supabaseData";
import { bootstrapSession, clearSessionToken } from "../lib/session";
import { replaceLiveCandidates, splitCandidatesByPeriod } from "../lib/partyScope";

export type UserRole = "student" | "admin" | "sslg_adviser" | null;
export type CommissionerRole =
  | "chief"
  | "screening_validation"
  | "electoral_board"
  | "grievance"
  /** 103: records-only designation — name + email, no login account. */
  | "appointment";

/**
 * 103 officer lifecycle.  Only `active` counts as serving the role
 * (vacancy checks, report signatories).  `on_leave` can still log in
 * (temporary absence); `retired`/`resigned` are signed out and refuse
 * login (migration 103's login gate).
 */
export type OfficerStatus = "active" | "on_leave" | "retired" | "resigned";

export interface CurrentUser {
  id: string;
  name: string;
  role: UserRole;
  email: string;
  commissionerRole?: CommissionerRole;
  /** 103: true when the signed-in officer is a co_commissioner — the
   *  sidebar titles them "Co-commissioner of …" (their primary's board)
   *  instead of with the primary's own title.  Set at login
   *  (mapStaffLoginRow) and re-derived from the profile RPC's role_type
   *  on every mount. */
  isCoCommissioner?: boolean;
  /** 030 forced-change flag (D-04): the next login must go through /change-password. */
  mustChangePassword: boolean;
  /** 073: optional photo.  Staff read it straight from here (profile RPC
   *  refresh); students resolve theirs from the students list, which is
   *  live after an upload — this copy (also returned by the profile RPC)
   *  serves the public Navbar for every role. */
  profilePictureUrl?: string;
}

export interface Student {
  id: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  gradeLevel: string;
  /** 145: the learner's class section (e.g. "Sampaguita").  Required at
   *  registration; copied verbatim from student_masterlist.section when
   *  the LRN matched (MASTER-02), so some legacy rows may be blank. */
  section?: string;
  gender: string;
  birthdate: string;
  lrn: string;
  status: "pending" | "approved" | "rejected";
  email?: string;
  password?: string;
  registeredAt: string;
  /** 072: optional student-uploaded photo (student-pictures bucket URL). */
  profilePictureUrl?: string;
  /** MASTER-02: 'automatic' — the registration matched the Student
   *  Masterlist (LRN + full name + birthdate + grade level + gender) and
   *  was approved with no human action; 'manual' — any mismatch (or no
   *  masterlist row), decided by the SSLG Adviser in Student Enrollment.
   *  Persisted in students.verification (migration 100). */
  verificationStatus?: "automatic" | "manual";
  mismatchCount?: number;
  /** 107: the account was disabled by the SSLG Adviser (the learner
   *  graduated or transferred to another school) — login is refused
   *  server-side by login_student_direct_v2. */
  disabled?: boolean;
  disabledReason?: "graduated" | "transferred";
}

export interface StudentMasterlistEntry {
  id: string;
  lrn: string;
  firstName: string;
  lastName: string;
  birthdate: string;
  gradeLevel: string;
  /** 145: SECTION column of the uploaded sheet (036), shown in the
   *  enrollment table and used to prefill/lock the registration field. */
  section?: string;
  gender?: string;
  schoolYear: string;
  enrollmentStatus: "enrolled" | "transferred" | "graduated" | "inactive";
  importedAt: string;
}

export interface Candidate {
  id: string;
  surname: string;
  givenName: string;
  middleName?: string;
  extensionName?: string;
  gradeLevel: string;
  position: string;
  partyAffiliation?: string;
  partyId?: string;
  gender: string;
  dateOfBirth: string;
  age: number;
  email: string;
  mobileNumber: string;
  landline?: string;
  homeAddress: string;
  /** 111 — the PSGC codes behind the address dropdowns, so editing restores
   *  the selection instead of forcing a re-pick. */
  addressProvinceCode?: string;
  addressCityCode?: string;
  addressBarangayCode?: string;
  parentGuardianName?: string;
  parentGuardianContact?: string;
  picture?: string;
  documents: {
    applicationForm: boolean;
    introductoryProfile: boolean;
    eafFront?: boolean;
    eafBack?: boolean;
  };
  eafFrontImage?: string;
  eafBackImage?: string;
  positionApprovalStatus?:
    | "notRequired"
    | "presidentApprovalRequired"
    | "presidentApproved"
    | "presidentRejected";
  partyDecidedAt?: string;
  leadershipProfile?: {
    qualities: string;
    /** Part IV Leadership Capsule guide question — its own answer, not the
     *  Introductory Profile's "inspiring student leader" essay. */
    capsuleQualities?: string;
    skills: string[];
    skillsExplanation: string;
    threeYearVision: string;
    makaDiyosProject?: string;
    makaDiyosDescription?: string;
    makaTaoProject?: string;
    makaTaoDescription?: string;
    makakalikasanProject?: string;
    makakalikasanDescription?: string;
    makabansaProject?: string;
    makabansaDescription?: string;
  };
  rejectionReason?: string;
  rejectionDetails?: string;
  rejectionTier?: "low" | "high";
  /** 144 — the student's own withdrawal.  `withdrawalReason` is the short
   *  Title (the only part published results show); `withdrawalDetails` is
   *  the Description (Screening + the Stage 5 proclamation disclosure).
   *  `withdrawnStage` is the lifecycle stage at withdrawal — 'application'
   *  marks the clean Stage 1 removal that never surfaces at Stage 5. */
  withdrawalReason?: string;
  withdrawalDetails?: string;
  withdrawnAt?: string;
  withdrawnStage?: ElectionStage;
  status: "ongoingSubmission" | "pending" | "approved" | "rejected" | "withdrawn";
  submittedAt: string;
  votes: number;
  studentId: string;
  electionPeriodId?: string;
}

export interface Commissioner {
  id: string;
  name: string;
  email: string;
  role: CommissionerRole;
  status: OfficerStatus;
  appointedAt: string;
}

export interface SslgAdviser {
  id: string;
  name: string;
  email: string;
  status: "active" | "inactive";
  createdAt: string;
}

/**
 * Where an election period sits in the lifecycle.
 *
 * `completed` is a retired period: 058's Reset Election Plan archives one by
 * setting this (and 131's Finalize Election does the same to a proclaimed
 * period), which is why every period lookup filters it out.
 * `cancelled` (131) is the other retired value: a period a reset put down
 * BEFORE its results were published and its winners proclaimed.  History is
 * never deleted (migration 052) — the row and its candidates simply stop
 * being the live one.
 */
export type ElectionStage =
  | "application"
  | "campaign"
  /** 060: the biometric enrolment window at the IoT kiosks. */
  | "fingerprint_registration"
  | "voting"
  | "results"
  | "completed"
  /** 131: a period a reset retired before its results were published
   *  and its winners proclaimed.  Terminal — never the current period. */
  | "cancelled";

export interface ElectionPeriod {
  id?: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  isActive: boolean;
  venue?: string;
  candidacyOpen?: boolean;
  nominationOpen?: boolean;
  resultsPublished?: boolean;
  officialListPosted?: boolean;
  campaignStartDate?: string;
  campaignStartTime?: string;
  campaignEndDate?: string;
  campaignEndTime?: string;
  planFinalized?: boolean;
  proclaimed?: boolean;
  proclaimedAt?: string;
  /** 058 column: date/time of the campaign (Rules Discussion) meeting. */
  rulesDiscussionAt?: string;
  /** 029 column: fixed D-06 voting method ('plurality' default). */
  votingMethod?: string;
  /** 082 column: Digital / Manual / Hybrid election modality ('digital'
   *  default).  Informational for now — it does not gate the kiosks. */
  electionModality?: string;
  /** 058 column: the authoritative lifecycle stage. */
  lifecycleStage?: ElectionStage;
  /** UNIQUE (020:404) — a reset that retires a period must pick a new one. */
  schoolYear?: string;
  /** 060 columns: the Fingerprint Registration window. RPC-owned — never
   *  written by the plain schedule editor (see buildElectionPeriodSyncPayload). */
  fingerprintRegistrationStartAt?: string;
  fingerprintRegistrationEndAt?: string;
  /** 081 columns: the merged publish & proclaim flow's board decision text.
   *  RPC-owned (proclaim_winners_rpc) — never in the schedule sync payload. */
  proclamationDecisionReason?: string;
  proclamationComplaintNote?: string;
  /** 113 column: when the Voting Stage was formally ended
   *  (end_voting_stage_rpc).  Close Voting leaves it null — Close and End
   *  both leave the stage at 'results', so this is what tells the Stage 4
   *  check mark and the publish gate that the stage was ENDED, not merely
   *  closed.  RPC-owned — never in the schedule sync payload. */
  votingEndedAt?: string | null;
}

/** 096: one supporting-evidence attachment on a complaint. */
export interface ComplaintEvidence {
  url: string;
  name: string;
}

/** 097: the Grievance Commissioner's classification of a resolution. */
export type ComplaintDecision = "substantiated" | "unsubstantiated" | "dismissed";

/** 127: a sanction the Grievance Commissioner may impose on a substantiated
 *  grievance.  "disqualification" additionally names the candidate(s) it
 *  removes from the election. */
export type ComplaintSanction = "verbal_warning" | "reprimand" | "disqualification";

/** 127: a candidate named by a Disqualification sanction. */
export interface DisqualifiedCandidate {
  id: string;
  name: string;
}

export interface Complaint {
  id: string;
  studentName: string;
  subject: string;
  description: string;
  /** 098: who/what the complaint is against (Nature-of-Complaint companion). */
  complaintAgainst?: string;
  status: "filed" | "accepted" | "rejected";
  submittedAt: string;
  /** 097: how the complaint was decided (null while filed / unclassified). */
  decision?: ComplaintDecision;
  /** 127: the sanctions imposed on a Substantiated Grievance (empty/absent
   *  for every other classification). */
  sanctions?: ComplaintSanction[];
  /** 127: candidates disqualified by a Disqualification sanction.  Names are
   *  denormalized so the public record can name them without a join. */
  disqualifiedCandidates?: DisqualifiedCandidate[];
  /** 096: the student's supporting evidence attachments. */
  evidence?: ComplaintEvidence[];
  /** 096: the Grievance Commissioner's findings evidence attachments. */
  findingsEvidence?: ComplaintEvidence[];
  /** Raw submitted_at timestamptz — drives the "filed at <time>" stamp. */
  submittedAtExact?: string;
  rejectionReason?: string;
  /** Commissioner working notes (086 findings_note) — editable while 'filed'. */
  findings?: string;
  incidentDate?: string;
  resolvedAt?: string;
  /** 092: denormalized name of the deciding Commissioner — students cannot
   *  read adminprofiles, so the response letter takes the name from here. */
  resolvedByName?: string;
  /** 089: the election the complaint was filed under.  Complaints only ever
   *  show for their own election — the DB trigger stamps it on insert. */
  electionPeriodId?: string;
}

export interface ReportTemplate {
  id: string;
  enclosure: string;
  title: string;
  ownerRole: CommissionerRole | "chief";
  category: "candidacy" | "grievance" | "results" | "audit" | "forms";
}

export interface KioskStatus {
  id: string;
  name: string;
  location: string;
  lastSeenAt?: string;
  syncStatus: "online" | "offline" | "syncing";
  queuedVotes: number;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  user: string;
  role: string;
  action: string;
  details: string;
  type: "info" | "warning" | "success" | "error";
}

export type NotificationType =
  | "candidacy_pending"
  | "candidacy_approved"
  | "candidacy_rejected"
  /** 144: a student withdrew their submitted/approved candidacy. */
  | "candidacy_withdrawn"
  | "official_list_posted"
  | "nomination_received"
  | "nomination_status_changed"
  | "party_membership_request"
  | "party_membership_approved"
  | "party_membership_rejected"
  | "student_registered"
  | "student_approved"
  | "student_rejected"
  | "complaint_filed"
  | "complaint_resolved"
  | "election_opened"
  | "election_closed"
  | "results_published"
  | "submitted_to_chief"
  | "rules_discussion_meeting"
  /** 060: Stage 3 opened — every voter is reminded to enrol at the kiosk. */
  | "fingerprint_registration"
  | "admin_notification";

export interface AppNotification {
  id: string;
  userId: string;
  role: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
  isRead: boolean;
  createdAt: string;
}

/**
 * A party row, read from public.parties.  The Apply page used to infer the
 * party list from candidate rows alone, which cannot see a party that has no
 * candidates yet — that is why a freshly created party (and any party whose
 * President is still with Screening) never appeared in the picker.
 */
export interface PartySummary {
  id: string;
  name: string;
  electionPeriodId: string;
  /** 141: the founding President's chosen ballot color (6-digit hex), if any. */
  color?: string;
}

interface AppContextType {
  currentUser: CurrentUser | null;
  setCurrentUser: (user: CurrentUser | null) => void;
  students: Student[];
  setStudents: (students: Student[]) => void;
  studentMasterlist: StudentMasterlistEntry[];
  setStudentMasterlist: (entries: StudentMasterlistEntry[]) => void;
  candidates: Candidate[];
  setCandidates: (candidates: Candidate[]) => void;
  /**
   * Candidate rows from every past election period.  History only — the live
   * election never reads them; the Admin Archive page is the one consumer.
   */
  archivedCandidates: Candidate[];
  parties: PartySummary[];
  setParties: (parties: PartySummary[]) => void;
  commissioners: Commissioner[];
  setCommissioners: (commissioners: Commissioner[]) => void;
  electionPeriod: ElectionPeriod;
  setElectionPeriod: (period: ElectionPeriod) => Promise<{ ok: boolean; message?: string }>;
  /**
   * Local state only — no database write.  Use this after an RPC has already
   * changed the row (the 058 lifecycle RPCs) so the UI reflects what the
   * server actually did instead of writing a second, unverified copy through
   * setElectionPeriod.
   */
  applyElectionPeriod: (period: ElectionPeriod) => void;
  complaints: Complaint[];
  setComplaints: (complaints: Complaint[]) => void;
  reportTemplates: ReportTemplate[];
  setReportTemplates: (reports: ReportTemplate[]) => void;
  kioskStatuses: KioskStatus[];
  setKioskStatuses: (statuses: KioskStatus[]) => void;
  homepageSettings: HomepageSettings;
  setHomepageSettings: (settings: HomepageSettings) => void;
  logs: LogEntry[];
  addLog: (entry: Omit<LogEntry, "id" | "timestamp">) => void;
  registeredLRNs: Set<string>;
  notifications: AppNotification[];
  unreadCount: number;
  markAsRead: (id: string) => Promise<void>;
  markAllAsRead: () => void;
  insertNotification: (notif: Omit<AppNotification, "id" | "isRead" | "createdAt">) => void;
  /**
   * Re-runs the provider's full Supabase fetch, replacing every list in
   * context.  Use after an RPC has committed server-side data that whole
   * screens read (e.g. the Electoral Board's seed injection) so the current
   * page shows the new rows without a page reload.  Best-effort for callers —
   * the DB write already succeeded, so a failed refresh must not mask it.
   */
  refreshData: () => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

/**
 * Site-wide homepage content, editable by the Chief Commissioner under
 * Homepage Setting (migration 115): the Election Guidelines file shown by
 * the Resources dropdown and the footer's Contact Us block.  A deliberate
 * singleton — the footer renders for logged-out visitors, so the row is
 * world-readable and only the RPC writes it.
 *
 * 119: the About CNNHS page's content rides in the same row — the brief
 * school information, the DepEd Vision and Mission, and Our Core Values.
 * An empty text field or an empty core_values array means "show the
 * school's shipped wording" (mapHomepageSettings / AboutCNNHSPage fall
 * back to the defaults below).
 */
export interface HomepageSettings {
  /** Public URL of the uploaded guidelines file (homepage-files bucket). */
  guidelinesUrl?: string;
  /** Original file name, kept for the "replace/remove" UI. */
  guidelinesName?: string;
  contactEmail: string;
  /** Address text — the footer turns it into a Google Maps link + embed. */
  location: string;
  /** 'HH:MM' strings, exactly what <input type="time"> submits. */
  officeHoursStart: string;
  officeHoursEnd: string;
  /** The profile paragraph under the school name on the About page. */
  briefInfo: string;
  /** The DepEd Vision statement (line breaks preserved on render). */
  vision: string;
  /** The DepEd Mission; lines starting with '•' render as bullet items. */
  mission: string;
  /** The "Our Core Values" cards — title + short gloss each. */
  coreValues: Array<{ title: string; gloss: string }>;
}

/** One "Our Core Values" card on the About page. */
export interface CoreValue {
  title: string;
  gloss: string;
}

/** The wording AboutCNNHSPage (and the footer) shipped with before the settings became editable. */
export const shippedAboutContent = {
  briefInfo:
    "CNNHS is a public secondary school in Daet, Camarines Norte, serving its learner community under the Department of Education. The school upholds the DepEd Vision, Mission, and Core Values in everything it does — including the election of its learner leaders.",
  vision: [
    "We dream of Filipinos",
    "who passionately love their country.",
    "And whose values also competencies.",
    "Also enable them to realize their full potential.",
    "And contribute meaningfully to building the nation.",
    "",
    "As a learner-centered public institution,",
    "the Department of Education.",
    "Continuously improves itself",
    "to better serve its stakeholders.",
  ].join("\n"),
  mission: [
    "To protect and promote the right of Filipino. To quality and equitable. Culture-base as well as complete basic education where:",
    "• Students also learn in a child-friendly. Gender-sensitive too. And also safe and motivating environment.",
    "• Teachers facilitate learning to nurture every learner.",
    "• Administrators and staff. As stewards of the institution also ensure enabling and supportive environment. And effective learning to happen.",
    "• Family, community, and stakeholders. Are also actively engaged. Also share responsibility for developing learners.",
  ].join("\n"),
  coreValues: [
    { title: "Maka-Diyos", gloss: "Love for God" },
    { title: "Maka-Tao", gloss: "Love for Fellowmen" },
    { title: "Maka-Kalikasan", gloss: "Love for Nature" },
    { title: "Maka-Bansa", gloss: "Love for Country" },
  ] as Array<CoreValue>,
};

/** The values the footer shipped with before settings became editable. */
export const defaultHomepageSettings: HomepageSettings = {
  contactEmail: "cnnhsonline@gmail.com",
  location: "Camarines Norte National High School, Daet, Camarines Norte, Philippines",
  officeHoursStart: "08:00",
  officeHoursEnd: "17:00",
  ...shippedAboutContent,
};

/** '08:00' -> '8:00 AM' — how homepage_settings office hours render everywhere. */
export function formatOfficeTime(value: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value || "");
  if (!match) return value || "";
  const hour = Number(match[1]);
  const minute = match[2];
  const suffix = hour >= 12 ? "PM" : "AM";
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minute} ${suffix}`;
}

export const emptyElectionPeriod: ElectionPeriod = {
  id: "",
  startDate: "",
  startTime: "",
  endDate: "",
  endTime: "",
  isActive: false,
  venue: "CNNHS Covered Court",
  candidacyOpen: false,
  nominationOpen: false,
  resultsPublished: false,
  officialListPosted: false,
  campaignStartDate: "",
  campaignStartTime: "",
  campaignEndDate: "",
  campaignEndTime: "",
  planFinalized: false,
  proclaimed: false,
  proclaimedAt: "",
  votingMethod: "plurality",
  electionModality: "digital",
  lifecycleStage: "application",
  schoolYear: "",
  fingerprintRegistrationStartAt: "",
  fingerprintRegistrationEndAt: "",
  proclamationDecisionReason: "",
  proclamationComplaintNote: "",
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(() => {
    try {
      const saved = localStorage.getItem("svock_current_user");
      return saved ? JSON.parse(saved) : null;
    } catch { return null; }
  });
  const [students, setStudentsState] = useState<Student[]>([]);
  const [studentMasterlist, setStudentMasterlist] = useState<StudentMasterlistEntry[]>([]);
  const [allCandidates, setCandidatesState] = useState<Candidate[]>([]);
  const [parties, setPartiesState] = useState<PartySummary[]>([]);
  const [commissioners, setCommissioners] = useState<Commissioner[]>([]);
  const [electionPeriod, setElectionPeriodState] = useState<ElectionPeriod>(emptyElectionPeriod);
  const [complaints, setComplaintsState] = useState<Complaint[]>([]);
  const [reportTemplates, setReportTemplates] = useState<ReportTemplate[]>([]);
  const [kioskStatuses, setKioskStatuses] = useState<KioskStatus[]>([]);
  const [homepageSettings, setHomepageSettingsState] = useState<HomepageSettings>(defaultHomepageSettings);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const registeredLRNs = new Set(students.map((s) => s.lrn));

  // One store, two views: every current-election screen reads `candidates`
  // (the live period only), so a past election's candidates can never show up
  // in the new one, while `archivedCandidates` keeps history reachable.
  // Derived here rather than split at load, so a period switch or reset
  // re-scopes without a reload.
  const { live: candidates, archived: archivedCandidates } = useMemo(
    () => splitCandidatesByPeriod(allCandidates, electionPeriod),
    [allCandidates, electionPeriod]
  );

  // useCallback: exposed as context.refreshData so RPC-driven flows (seed
  // injection, kiosk status changes) can re-pull every list without a reload;
  // setters and fetchSupabaseState are all stable, so the deps are empty.
  const loadSupabaseState = useCallback(async () => {
    const state = await fetchSupabaseState();
    if (!state) return;

    setStudentsState(state.students);
    setStudentMasterlist(state.studentMasterlist);
    setCandidatesState(state.candidates);
    setPartiesState(state.parties);
    setCommissioners(state.commissioners);
    setElectionPeriodState(state.electionPeriod || emptyElectionPeriod);
    setComplaintsState(state.complaints);
    setReportTemplates(state.reportTemplates);
    setKioskStatuses(state.kioskStatuses);
    setHomepageSettingsState(state.homepageSettings);
    setLogs(state.logs);
  }, []);

  // Re-run on login/logout, not just mount: the initial mount happens on
  // the login page where no session token exists yet, so the very first
  // fetch runs unauthenticated and (per RLS) returns empty lists.  When
  // currentUser changes the token is already saved, so this refetch finally
  // returns the real data (previously a page reload was required).
  useEffect(() => {
    if (!isSupabaseConfigured) return;

    loadSupabaseState();
  }, [currentUser?.id]);

  // Session bootstrap (phase-02 spine): when a saved user exists, validate
  // the saved session token against the server once per mount.  A dead
  // token clears the user and redirects to login with a notice; a missing
  // token (legacy admin/officer/adviser sessions, until 023 mints them)
  // keeps the saved user untouched.
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    if (!currentUser?.id) return;

    let cancelled = false;
    bootstrapSession(supabase).then(async ({ valid, expired }) => {
      if (cancelled) return;
      if (expired) {
        localStorage.removeItem("svock_current_user");
        setCurrentUser(null);
        window.location.assign("/login?notice=session_expired");
        return;
      }
      if (valid) {
        // D-14 refresh-safe gate: the forced-change flag lives in the
        // stored user blob AND is re-read from the server on every mount,
        // so a page refresh can never bypass /change-password.
        try {
          const profile = await getCurrentProfileRpc();
          if (cancelled || !profile) return;
          // Identity re-sync: the stored blob is written at login and would
          // otherwise keep a stale name/email forever (068 regenerated every
          // officer's name in adminprofiles — the sidebar/header/profile all
          // read currentUser.name, so they must follow the DB).  Kept
          // separate from the forced-change flag, whose re-read is the D-14
          // refresh-safe gate.
          const flagChanged =
            Boolean(profile.must_change_password) !== Boolean(currentUser.mustChangePassword);
          const identityChanged =
            (profile.full_name || currentUser.name) !== currentUser.name ||
            (profile.email || currentUser.email) !== currentUser.email ||
            (profile.profile_picture_url || undefined) !== currentUser.profilePictureUrl;
          // The profile RPC returns the raw adminprofiles.role_type as
          // `role` for staff (073), so the co-commissioner flag is
          // re-derived here — stored blobs written before the flag existed
          // self-heal instead of showing the primary's title until the
          // next login.
          const isCoCommissioner = profile.role === "co_commissioner";
          const coChanged = isCoCommissioner !== Boolean(currentUser.isCoCommissioner);
          if (flagChanged || identityChanged || coChanged) {
            const merged: CurrentUser = {
              ...currentUser,
              name: profile.full_name || currentUser.name,
              email: profile.email || currentUser.email,
              mustChangePassword: profile.must_change_password,
              profilePictureUrl: profile.profile_picture_url || undefined,
              isCoCommissioner,
            };
            localStorage.setItem("svock_current_user", JSON.stringify(merged));
            setCurrentUser(merged);
          }
        } catch {
          // Profile refresh is best-effort; the stored flag still gates.
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  // D-05 cross-tab logout sync: when another tab removes the token or the
  // saved user (or clears localStorage), this tab logs out too. Read-only —
  // the handler only reads the watched keys and never touches session.ts
  // primitives (AUTH-04 single-writer rule).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      const keyedRemoval =
        (e.key === "svock_session_token" || e.key === "svock_current_user") &&
        e.newValue === null;
      const clearRemoval =
        e.key === null &&
        localStorage.getItem("svock_session_token") === null &&
        localStorage.getItem("svock_current_user") === null;
      if (!keyedRemoval && !clearRemoval) return;

      // Re-read CURRENT storage before acting: a queued removal event can
      // arrive after this tab has already logged in again, and a fresh
      // session (either key present) must not be bounced.
      if (
        localStorage.getItem("svock_session_token") !== null ||
        localStorage.getItem("svock_current_user") !== null
      ) {
        return;
      }

      setCurrentUser(null);
      window.location.assign("/login?notice=session_expired");
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setStudents = (next: Student[]) => {
    setStudentsState((previous) => {
      if (isSupabaseConfigured) void syncStudents(next, previous);
      return next;
    });
  };

  // Callers pass the live-period list (usually mapped from `candidates`), so
  // the write replaces the live rows and carries archived history over
  // untouched.  The functional form is required: the store is the full
  // candidate list, and reading it from a stale closure could drop rows.
  const setCandidates = (next: Candidate[]) => {
    setCandidatesState((previous) =>
      replaceLiveCandidates(previous, next, electionPeriod)
    );
  };

  // Parties are read-only here: creation and membership both go through
  // submit_candidacy_rpc, so there is no client-side write to sync.
  const setParties = (next: PartySummary[]) => {
    setPartiesState(next);
  };

  const setElectionPeriod = (period: ElectionPeriod) => {
    setElectionPeriodState(period);
    if (isSupabaseConfigured) return syncElectionPeriod(period);
    return Promise.resolve({ ok: true });
  };

  // No DB write: the caller has already persisted through an RPC.
  const applyElectionPeriod = (period: ElectionPeriod) => {
    setElectionPeriodState(period);
  };

  const setComplaints = (next: Complaint[]) => {
    setComplaintsState((previous) => {
      if (isSupabaseConfigured) void syncComplaints(next, previous);
      return next;
    });
  };

  const addLog = (entry: Omit<LogEntry, "id" | "timestamp">) => {
    const now = new Date();
    const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    setLogs((prev) => [{ ...entry, id: `l${Date.now()}`, timestamp }, ...prev]);
    if (isSupabaseConfigured) void insertAuditLog(entry, currentUser?.id);
  };

  const markAsRead = async (id: string) => {
    const wasRead = notifications.find((n) => n.id === id)?.isRead ?? false;
    setNotifications((prev) => prev.map((n) => n.id === id ? { ...n, isRead: true } : n));
    if (!isSupabaseConfigured || !supabase) return;
    try {
      const { error } = await supabase.rpc("mark_notification_read_rpc", { p_notification_id: id });
      if (error) throw error;
    } catch {
      // The write did not persist — undo the optimistic flag so the UI never
      // claims a read that the database does not have (it would reappear
      // unread on the next fetch anyway).
      setNotifications((prev) => prev.map((n) => n.id === id ? { ...n, isRead: wasRead } : n));
    }
  };

  const markAllAsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    if (isSupabaseConfigured && currentUser?.id) {
      supabase!.rpc("mark_all_notifications_read_rpc", { p_user_id: currentUser.id }).then(() => {}, () => {});
    }
  };

  const insertNotification = (notif: Omit<AppNotification, "id" | "isRead" | "createdAt">) => {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full: AppNotification = { ...notif, id, isRead: false, createdAt };
    setNotifications((prev) => [full, ...prev]);
    if (isSupabaseConfigured) {
      supabase!.rpc("insert_notification_rpc", {
        p_user_id: notif.userId,
        p_role: notif.role,
        p_type: notif.type,
        p_title: notif.title,
        p_message: notif.message,
        p_link: notif.link || null,
      }).then(() => {}, () => {});
    }
  };

  const fetchNotifications = async () => {
    if (!isSupabaseConfigured || !supabase || !currentUser?.id) return;
    const { data } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (data) {
      setNotifications(data.map((row: any) => ({
        id: row.id,
        userId: row.user_id,
        role: row.role,
        type: row.type,
        title: row.title,
        message: row.message,
        link: row.link || undefined,
        isRead: row.is_read,
        createdAt: row.created_at,
      })));
    }
  };

  useEffect(() => {
    if (currentUser?.id) {
      fetchNotifications();
    }
  }, [currentUser?.id]);

  const persistCurrentUser = useCallback((user: CurrentUser | null) => {
    if (user) localStorage.setItem("svock_current_user", JSON.stringify(user));
    else {
      localStorage.removeItem("svock_current_user");
      // A session token must never outlive the user session it belongs to;
      // this single point covers every logout path (sidebar, header, navbar).
      clearSessionToken();
    }
    setCurrentUser(user);
  }, []);

  return (
    <AppContext.Provider value={{
      currentUser,
      setCurrentUser: persistCurrentUser,
      students,
      setStudents,
      studentMasterlist,
      setStudentMasterlist,
      candidates,
      setCandidates,
      archivedCandidates,
      parties,
      setParties,
      commissioners,
      setCommissioners,
      electionPeriod,
      setElectionPeriod,
      applyElectionPeriod,
      complaints,
      setComplaints,
      reportTemplates,
      setReportTemplates,
      kioskStatuses,
      setKioskStatuses,
      homepageSettings,
      setHomepageSettings: setHomepageSettingsState,
      logs,
      addLog,
      registeredLRNs,
      notifications,
      unreadCount,
      markAsRead,
      markAllAsRead,
      insertNotification,
      refreshData: loadSupabaseState,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used within AppProvider");
  return context;
}
