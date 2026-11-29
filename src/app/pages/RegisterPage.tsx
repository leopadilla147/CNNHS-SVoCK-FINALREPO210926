import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  CheckCircle,
  AlertCircle,
  Eye,
  EyeOff,
  GraduationCap,
  Lock,
  MailCheck,
  UserCheck,
} from "lucide-react";
import { motion } from "motion/react";
import { useApp } from "../context/AppContext";
import { isSupabaseConfigured } from "../lib/supabase";
import {
  checkEmailRegistration,
  checkLrnRegistration,
  getMasterlistRecord,
  matchesMasterlistRecord,
  registerStudentDirect,
  sendRegistrationEmailCode,
  verifyRegistrationEmail,
  type MasterlistMatchRecord,
} from "../lib/supabaseData";
import { useConfirm } from "../lib/useConfirm";
import { checkEmailDomainDeliverable } from "../lib/emailDomain";
import {
  MONTH_NAMES,
  birthYearOptions,
  daysInMonth,
  joinBirthdate,
  splitBirthdate,
  validateBirthdate,
  type BirthdateParts,
} from "../lib/birthdate";
import cnnhsLogo from "../assets/CNNHS_Logo1.png";

const GRADE_LEVELS = ["Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12"];
const GENDERS = ["Male", "Female"];

// Email shape gate — shared by the submit validation and the verification
// send button (the edge function re-checks it server-side).
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Registration email verification (migration 142): after a code is emailed
// the visitor must verify the address before the registration can be
// submitted.  The server enforces this for real — a BEFORE INSERT trigger
// consumes a verified code row on every anon students insert — so the flag
// here is only the UI half of the gate.
const RESEND_COOLDOWN_SECONDS = 120;

// LRN-first flow (REG-LRN-01): the LRN is the first field and is checked
// against the system as soon as 12 digits are typed.
//   approved       -> block: already registered, go to login
//   pendingReview  -> block: a registration is already on file
//   inMasterlist   -> allowed, but details must match the masterlist exactly
//   notFound       -> allowed: registers as pending for SSLG Adviser review
type LrnStatus = "idle" | "checking" | "approved" | "pendingReview" | "inMasterlist" | "notFound" | "error";

// Email-domain deliverability (instant half of the 142 OTP proof): once the
// address is well-formed, its domain's MX/A records are looked up over
// DNS-over-HTTPS.  "bad" blocks the code send and the submit; "unknown"
// (offline / blocked resolver) never blocks — the OTP remains the real gate.
type EmailDomainStatus = "idle" | "checking" | "ok" | "bad" | "unknown";

// Live "already registered?" check (143) — the email sibling of the LRN
// check above.  "registered" blocks the code send and the submit; any
// other verdict stays silent (the Send-click 409 + insert constraint are
// the enforcement layers).
type EmailRegisteredStatus = "idle" | "checking" | "registered" | "free" | "error";

interface InputFieldProps {
  label: string;
  field: string;
  type?: string;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  value: string;
  onChange: (field: string, value: string) => void;
  error?: string;
  disabled?: boolean;
}

const InputField = ({
  label,
  field,
  type = "text",
  placeholder,
  required = true,
  hint,
  value,
  onChange,
  error,
  disabled = false,
}: InputFieldProps) => (
  <div>
    <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
      {label} {required && <span className="text-red-500 font-bold ml-0.5">*</span>}
    </label>
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(field, e.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      className={`w-full px-3.5 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
        disabled
          ? "opacity-60 cursor-not-allowed bg-gray-100 border border-gray-200 text-gray-500 shadow-[inset_0_1px_2px_rgba(0,0,0,0.04)]"
          : error
            ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100 focus:border-red-500"
            : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 placeholder:text-gray-400 shadow-[0_2px_4px_rgba(0,0,0,0.02),inset_0_1px_2px_rgba(0,0,0,0.02)] focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
      }`}
    />
    {hint && !error && <p className="text-xs text-gray-500 mt-1 font-medium">{hint}</p>}
    {error && (
      <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
        <AlertCircle size={14} className="shrink-0" /> {error}
      </p>
    )}
  </div>
);

interface BirthdateFieldProps {
  label: string;
  /** Full "YYYY-MM-DD" value (empty string when nothing is picked yet). */
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

// Birthdate as three compact dropdowns (month / day / year) sized to fit a
// date.  lib/birthdate gates the year list to the allowed age window — no
// year from the last 5 years or beyond 100 years back is ever offered — and
// validateBirthdate re-checks the exact date on submit.
const BirthdateField = ({ label, value, onChange, error }: BirthdateFieldProps) => {
  // The dropdowns keep a local draft so a half-picked date (e.g. just the
  // month) stays visible; only a complete date is emitted to the form as
  // "YYYY-MM-DD".  When the form value is replaced from outside (prefill),
  // the draft adopts it.
  const [parts, setParts] = useState<BirthdateParts>(() => splitBirthdate(value));
  useEffect(() => {
    if (value !== joinBirthdate(parts.year, parts.month, parts.day)) {
      setParts(splitBirthdate(value));
    }
    // Re-sync only on outside changes; `parts` is the local draft itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const years = birthYearOptions();
  const currentYear = new Date().getFullYear();
  // Without a year yet, size February by the current year; picking a year
  // re-clamps the day (e.g. Feb 29 in a non-leap year drops to 28).
  const maxDay = parts.month
    ? daysInMonth(parts.year ? parseInt(parts.year, 10) : currentYear, parseInt(parts.month, 10))
    : 31;

  const emit = (next: BirthdateParts) => {
    setParts(next);
    onChange(joinBirthdate(next.year, next.month, next.day));
  };

  // Switching to a shorter month clamps an out-of-range day (Jan 31 -> Feb 28)
  // rather than leaving an impossible date in state.
  const changeMonth = (month: string) => {
    const max = month
      ? daysInMonth(parts.year ? parseInt(parts.year, 10) : currentYear, parseInt(month, 10))
      : 31;
    const day = parts.day && parseInt(parts.day, 10) > max ? String(max) : parts.day;
    emit({ ...parts, month, day });
  };

  const changeYear = (year: string) => {
    const max = parts.month
      ? daysInMonth(year ? parseInt(year, 10) : currentYear, parseInt(parts.month, 10))
      : 31;
    const day = parts.day && parseInt(parts.day, 10) > max ? String(max) : parts.day;
    emit({ ...parts, year, day });
  };

  const selectClass = `min-w-0 px-2 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
    error
      ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100 focus:border-red-500"
      : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 shadow-[0_2px_4px_rgba(0,0,0,0.02),inset_0_1px_2px_rgba(0,0,0,0.02)] focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
  }`;

  return (
    <div>
      <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
        {label} <span className="text-red-500 font-bold ml-0.5">*</span>
      </label>
      <div className="flex gap-2">
        <select
          aria-label="Birth month"
          value={parts.month}
          onChange={(e) => changeMonth(e.target.value)}
          className={`${selectClass} flex-[1.5]`}
        >
          <option value="">Month</option>
          {MONTH_NAMES.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Birth day"
          value={parts.day}
          onChange={(e) => emit({ ...parts, day: e.target.value })}
          className={`${selectClass} flex-[0.7]`}
        >
          <option value="">Day</option>
          {Array.from({ length: maxDay }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select
          aria-label="Birth year"
          value={parts.year}
          onChange={(e) => changeYear(e.target.value)}
          className={`${selectClass} flex-[1]`}
        >
          <option value="">Year</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
          <AlertCircle size={14} className="shrink-0" /> {error}
        </p>
      )}
    </div>
  );
};

export default function RegisterPage() {
  const { students, setStudents, addLog } = useApp();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    firstName: "",
    middleName: "",
    lastName: "",
    gradeLevel: "",
    section: "",
    gender: "",
    birthdate: "",
    lrn: "",
    email: "",
    password: "",
    confirmPassword: "",
  });

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const [submittedStatus, setSubmittedStatus] = useState<"approved" | "pending">("pending");
  const [loading, setLoading] = useState(false);
  const [lrnStatus, setLrnStatus] = useState<LrnStatus>("idle");
  const [masterRecord, setMasterRecord] = useState<MasterlistMatchRecord | null>(null);
  const [mismatch, setMismatch] = useState(false);

  // Email verification (142): the code is bound to the exact address it was
  // sent to; editing the email resets the whole verification.
  const [emailVerified, setEmailVerified] = useState(false);
  const [codeSentTo, setCodeSentTo] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [domainStatus, setDomainStatus] = useState<EmailDomainStatus>("idle");
  const [emailRegisteredStatus, setEmailRegisteredStatus] = useState<EmailRegisteredStatus>("idle");
  const submitConfirm = useConfirm({
    title: "Submit Registration?",
    description: "Are you sure you want to register with the provided information?",
    confirmText: "Submit",
  });

  // Sequence guard: only the newest LRN check may update state, so a slow
  // in-flight response can never overwrite the result of a newer one.
  const lrnCheckSeq = useRef(0);

  const capitalizeFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  const nameFields = new Set(["firstName", "middleName", "lastName"]);

  const update = (field: string, value: string) => {
    let v = value;
    if (field === "lrn") v = value.replace(/\D/g, "").slice(0, 12);
    else if (nameFields.has(field)) v = capitalizeFirst(value);
    setForm((f) => ({ ...f, [field]: v }));
    setErrors((e) => ({ ...e, [field]: "" }));
    setMismatch(false);
    if (field === "email") {
      // The verification is bound to the exact address it was sent to — a
      // new address needs a new code.
      setEmailVerified(false);
      setEmailCode("");
      setCodeSentTo("");
      setCodeError("");
    }
  };

  // Resend countdown: a chained 1s timeout keeps the label ticking without
  // stacking intervals when the effect re-runs.
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  // Sequence guard: only the newest domain check may update state, so a slow
  // DNS answer can never overwrite the verdict of a newer address (same
  // pattern as the LRN check below).
  const emailDomainSeq = useRef(0);

  const runDomainCheck = useCallback(async (email: string) => {
    const seq = ++emailDomainSeq.current;
    setDomainStatus("checking");
    try {
      const verdict = await checkEmailDomainDeliverable(email);
      if (emailDomainSeq.current !== seq) return;
      setDomainStatus(verdict === true ? "ok" : verdict === false ? "bad" : "unknown");
    } catch {
      if (emailDomainSeq.current !== seq) return;
      setDomainStatus("unknown");
    }
  }, []);

  // Domain pre-check: 600ms after the address becomes well-formed (the
  // debounce restarts on every keystroke).  The verdict only ever BLOCKS
  // when it is definitively "bad" — an offline or blocked resolver yields
  // "unknown" and the emailed OTP stays the real mailbox proof.
  useEffect(() => {
    const email = form.email.trim();
    if (!EMAIL_PATTERN.test(email)) {
      emailDomainSeq.current++;
      setDomainStatus("idle");
      return;
    }
    const timer = setTimeout(() => {
      void runDomainCheck(email);
    }, 600);
    return () => clearTimeout(timer);
  }, [form.email, runDomainCheck]);

  // Sequence guard for the registered-email check (same pattern as above).
  const emailRegSeq = useRef(0);

  const runEmailRegistrationCheck = useCallback(async (email: string) => {
    const seq = ++emailRegSeq.current;
    setEmailRegisteredStatus("checking");
    try {
      const check = await checkEmailRegistration(email);
      if (emailRegSeq.current !== seq) return;
      setEmailRegisteredStatus(check.inStudents || check.inStaff ? "registered" : "free");
    } catch {
      if (emailRegSeq.current !== seq) return;
      // RPC missing or a network hiccup — stay silent; the Send-click 409
      // and the insert constraint are the real gates.
      setEmailRegisteredStatus("error");
    }
  }, []);

  // Live "already registered?" check: same 600ms debounce as the domain
  // check, so one pause in typing resolves both.  Only runs when Supabase
  // is configured (it is a database lookup, unlike the DNS check).
  useEffect(() => {
    const email = form.email.trim();
    if (!EMAIL_PATTERN.test(email) || !isSupabaseConfigured) {
      emailRegSeq.current++;
      setEmailRegisteredStatus("idle");
      return;
    }
    const timer = setTimeout(() => {
      void runEmailRegistrationCheck(email);
    }, 600);
    return () => clearTimeout(timer);
  }, [form.email, runEmailRegistrationCheck]);

  const handleSendCode = async () => {
    const email = form.email.trim();
    if (!EMAIL_PATTERN.test(email) || sendingCode || resendIn > 0 || domainStatus === "bad" || emailRegisteredStatus === "registered") return;
    setSendingCode(true);
    setCodeError("");
    try {
      await sendRegistrationEmailCode(email);
      setCodeSentTo(email);
      setEmailCode("");
      setEmailVerified(false);
      setResendIn(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : "Unable to send the verification code.");
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerifyCode = async () => {
    const email = form.email.trim();
    const code = emailCode.trim();
    if (!code || verifyingCode || !codeSentTo) return;
    setVerifyingCode(true);
    setCodeError("");
    try {
      await verifyRegistrationEmail(email, code);
      setEmailVerified(true);
      setErrors((e) => ({ ...e, email: "" }));
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : "Invalid or expired verification code.");
    } finally {
      setVerifyingCode(false);
    }
  };

  /**
   * Search the system for an LRN and apply the resulting status.  Returns
   * the resolved status plus the enrolled masterlist record (when found) so
   * the submit handler can enforce the exact-match rule without waiting for
   * another render.
   */
  const runLrnCheck = useCallback(async (value: string): Promise<{ status: LrnStatus; record: MasterlistMatchRecord | null }> => {
    const seq = ++lrnCheckSeq.current;
    setLrnStatus("checking");
    setMasterRecord(null);
    const apply = (status: LrnStatus, record: MasterlistMatchRecord | null = null) => {
      if (lrnCheckSeq.current !== seq) return;
      setLrnStatus(status);
      setMasterRecord(record);
    };
    try {
      const check = await checkLrnRegistration(value);
      if (lrnCheckSeq.current !== seq) return { status: "idle", record: null };
      if (check.inStudents && check.studentStatus === "approved") {
        apply("approved");
        return { status: "approved", record: null };
      }
      if (check.inStudents) {
        // Any other students row (pending/rejected) means a registration is
        // already on file for this LRN — block duplicate registrations.
        apply("pendingReview");
        return { status: "pendingReview", record: null };
      }
      if (check.inMasterlist) {
        const record = await getMasterlistRecord(value);
        if (lrnCheckSeq.current !== seq) return { status: "idle", record: null };
        // The masterlist is authoritative: if it holds no middle name for
        // this learner, the Middle Name input is locked and any typed value
        // is dropped so nothing stale reaches the insert.
        if (record && !record.middle_name?.trim()) {
          setForm((f) => (f.middleName ? { ...f, middleName: "" } : f));
        }
        // Same authority rule for the section (145): when the masterlist
        // holds one, the Section input is prefilled with exactly that value
        // (and locked via masterHasSection) so it can never drift from the
        // enrolled record.
        const masterSection = record?.section?.trim();
        if (masterSection) {
          setForm((f) => (f.section === masterSection ? f : { ...f, section: masterSection }));
        }
        const status: LrnStatus = record ? "inMasterlist" : "notFound";
        apply(status, record);
        return { status, record };
      }
      apply("notFound");
      return { status: "notFound", record: null };
    } catch {
      apply("error");
      return { status: "error", record: null };
    }
  }, []);

  // Auto-check: 400ms after the LRN reaches exactly 12 digits.
  useEffect(() => {
    const value = form.lrn.trim();
    if (!/^\d{12}$/.test(value)) {
      lrnCheckSeq.current++;
      setLrnStatus("idle");
      setMasterRecord(null);
      return;
    }
    if (!isSupabaseConfigured) return;
    const timer = setTimeout(() => {
      void runLrnCheck(value);
    }, 400);
    return () => clearTimeout(timer);
  }, [form.lrn, runLrnCheck]);

  const validate = () => {
    const newErrors: Record<string, string> = {};
    if (!form.firstName.trim()) newErrors.firstName = "First name is required.";
    if (!form.lastName.trim()) newErrors.lastName = "Last name is required.";
    if (!form.gradeLevel) newErrors.gradeLevel = "Grade level is required.";
    // 145: the class section is part of the official record — required for
    // every registration, and locked to the masterlist value when it has one.
    if (!form.section.trim()) newErrors.section = "Section is required.";
    if (!form.gender) newErrors.gender = "Gender is required.";
    if (!form.birthdate) {
      newErrors.birthdate = "Birthdate is required.";
    } else {
      // Age window rule (shared with candidacy): older than 5 years, at most
      // 100 — the dropdowns already exclude those years, this guards the
      // exact date (e.g. a late-2021 birthday that is still under 5).
      const birthdateError = validateBirthdate(form.birthdate);
      if (birthdateError) newErrors.birthdate = birthdateError;
    }
    if (!form.lrn.trim()) {
      newErrors.lrn = "LRN is required.";
    } else if (!/^\d{12}$/.test(form.lrn.trim())) {
      newErrors.lrn = "LRN must be exactly 12 digits.";
    } else if (lrnStatus === "approved") {
      newErrors.lrn = "This LRN is already registered and approved. Please log in instead.";
    } else if (lrnStatus === "pendingReview") {
      newErrors.lrn = "This LRN already has a registration awaiting SSLG Adviser review.";
    }
    if (!form.email.trim()) {
      newErrors.email = "Email is required.";
    } else if (!EMAIL_PATTERN.test(form.email)) {
      newErrors.email = "Please enter a valid email address.";
    } else if (students.some((s) => s.email === form.email)) {
      newErrors.email = "This email is already registered.";
    } else if (domainStatus === "bad") {
      // Definitive DNS verdict: the domain has no mail capability at all.
      newErrors.email = "This email domain cannot receive mail — check the address for typos.";
    } else if (emailRegisteredStatus === "registered") {
      // Live 143 verdict — same message the Send-click 409 would give.
      newErrors.email = "This email is already registered. Please log in instead or use a different email.";
    } else if (!emailVerified) {
      // The server enforces this too (142 insert trigger) — this message
      // just saves the round trip and points at the verification controls.
      newErrors.email = "Please verify this email address with the code we sent before submitting.";
    }
    if (!form.password) {
      newErrors.password = "Password is required.";
    } else if (form.password.length < 6) {
      newErrors.password = "Password must be at least 6 characters.";
    }
    if (form.password !== form.confirmPassword) {
      newErrors.confirmPassword = "Passwords do not match.";
    }
    return newErrors;
  };

  const handleSubmit = async () => {
    const newErrors = validate();
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    if (!isSupabaseConfigured) {
      setErrors({ email: "System is not connected to the database. Please try again later." });
      return;
    }

    setLoading(true);
    try {
      // Fresh LRN check at submit time — the banner state may be stale.
      const { status, record } = await runLrnCheck(form.lrn.trim());
      if (status === "approved") {
        setErrors({ lrn: "This LRN is already registered and approved. Please log in instead." });
        return;
      }
      if (status === "pendingReview") {
        setErrors({ lrn: "This LRN already has a registration awaiting SSLG Adviser review." });
        return;
      }
      // Locked MASTER-02 rule: an LRN found in the masterlist must match it
      // exactly — any mismatch blocks registration before anything is stored.
      if (record && !matchesMasterlistRecord(
        {
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          birthdate: form.birthdate,
          gradeLevel: form.gradeLevel,
          gender: form.gender,
          section: form.section.trim(),
        },
        record,
      )) {
        setMismatch(true);
        return;
      }
      setMismatch(false);

      const ok = await submitConfirm.confirm();
      if (!ok) return;

      const newStudent = await registerStudentDirect({
        firstName: form.firstName.trim(),
        middleName: form.middleName.trim() || undefined,
        lastName: form.lastName.trim(),
        gradeLevel: form.gradeLevel,
        gender: form.gender,
        section: form.section.trim(),
        birthdate: form.birthdate,
        lrn: form.lrn.trim(),
        email: form.email.trim(),
        password: form.password,
      });

      setStudents([...students, newStudent]);
      setSubmittedStatus(newStudent.status === "approved" ? "approved" : "pending");
      addLog({
        // newStudent carries the stored Title Cased name, not the raw input.
        user: `${newStudent.firstName} ${newStudent.lastName}`,
        role: "Student",
        action: "Student Registration",
        details: `Student registered (LRN: ${form.lrn}) - ${newStudent.status === "approved" ? "Auto approved via Student Masterlist" : "Awaiting SSLG Adviser review"}`,
        type: newStudent.status === "approved" ? "success" : "info",
      });
      setSubmitted(true);
    } catch (err) {
      setErrors({
        email: err instanceof Error ? err.message : "Unable to submit registration.",
      });
    } finally {
      setLoading(false);
    }
  };

  if (submitted) {
    return (
      <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-12 bg-gray-50">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.35 }}
          className="bg-white rounded-3xl shadow-[0_20px_50px_-10px_rgba(0,0,0,0.1),inset_0_1px_0_rgba(255,255,255,1)] border border-gray-200/90 border-b-[4px] border-b-gray-300 p-8 sm:p-12 max-w-lg w-full text-center relative overflow-hidden"
        >
          {/* Top accent gradient bar */}
          <div
            className="absolute top-0 left-0 right-0 h-2"
            style={{ background: "linear-gradient(90deg, #5C0102, #8B0103)" }}
          />

          <div
            className="w-20 h-20 rounded-2xl flex items-center justify-center mx-auto mb-6 shadow-[0_6px_16px_rgba(92,1,2,0.12),inset_0_1px_0_rgba(255,255,255,0.9)] border border-rose-100 border-b-[2.5px] border-b-rose-200"
            style={{ backgroundColor: "rgba(92, 1, 2, 0.06)" }}
          >
            <CheckCircle size={40} style={{ color: "#5C0102" }} />
          </div>

          <h2 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-3 tracking-tight">
            Registration Submitted!
          </h2>

          <p className="text-gray-600 text-sm sm:text-base leading-relaxed mb-6 max-w-sm mx-auto">
            {submittedStatus === "approved" ? (
              <>
                Your registration details matched the official{" "}
                <strong>Student Masterlist</strong> (LRN, full name, birthdate,
                grade level, section, and gender). Your account has been{" "}
                <strong>automatically approved</strong> and is ready for login.
              </>
            ) : (
              <>
                Your registration has been submitted successfully. Your account is
                now <strong>awaiting SSLG Adviser review</strong>.
              </>
            )}
          </p>

          {submittedStatus === "pending" && (
            <div className="bg-gradient-to-b from-amber-50 to-amber-100/40 border border-amber-200/90 border-b-[3px] border-b-amber-300 rounded-2xl p-4 text-xs sm:text-sm text-amber-800 mb-6 text-left flex items-start gap-3 shadow-[0_2px_6px_rgba(245,158,11,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
              <AlertCircle size={18} className="text-amber-600 shrink-0 mt-0.5" />
              <span>
                The SSLG Adviser can approve your account from Student Enrollment once your details are verified against school records.
              </span>
            </div>
          )}

          <Link
            to="/login"
            className="block w-full py-3.5 text-white rounded-xl text-sm font-bold text-center transition-all duration-150 hover:brightness-105 active:translate-y-[2px] active:border-b-2 shadow-[0_6px_16px_rgba(92,1,2,0.25),inset_0_1px_0_rgba(255,255,255,0.25)] border-b-[3.5px] border-b-[#380001] cursor-pointer"
            style={{ background: "linear-gradient(135deg, #5C0102 0%, #7A0103 100%)" }}
          >
            Go to Login
          </Link>
        </motion.div>
      </div>
    );
  }

  const lrnBlocked = lrnStatus === "approved" || lrnStatus === "pendingReview";

  const emailValid = EMAIL_PATTERN.test(form.email.trim());
  const cooldownLabel = `${Math.floor(resendIn / 60)}:${String(resendIn % 60).padStart(2, "0")}`;

  // The masterlist is authoritative on the middle name: no middle name on
  // record means the learner has none, so the input is locked.  Everyone
  // else (not in masterlist / still checking / errored) keeps a free field.
  const masterHasNoMiddleName = Boolean(masterRecord) && !masterRecord?.middle_name?.trim();

  // 145: same authority rule for the section — when the masterlist holds
  // one, the input is prefilled with exactly that value and locked; a
  // masterlist row without a section (or no masterlist row at all) keeps
  // the field free (still required).
  const masterHasSection = Boolean(masterRecord?.section?.trim());

  const lrnBanner = (() => {
    if (lrnStatus === "checking") {
      return (
        <div className="flex items-center gap-2.5 bg-gray-50/90 border border-gray-200/90 border-b-[2.5px] border-b-gray-300 rounded-xl p-3 text-xs text-gray-600 shadow-[0_2px_4px_rgba(0,0,0,0.02),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <div className="w-4 h-4 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin shrink-0" />
          <span>Checking LRN in the system...</span>
        </div>
      );
    }
    if (lrnStatus === "approved") {
      return (
        <div className="flex items-start gap-2.5 bg-gradient-to-b from-red-50 to-red-100/40 border border-red-200/90 border-b-[3px] border-b-red-300 rounded-xl p-3.5 text-xs text-red-700 shadow-[0_4px_10px_rgba(239,68,68,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-600" />
          <span className="leading-relaxed">
            This LRN is already registered and approved. Please{" "}
            <Link to="/login" className="underline font-bold hover:text-red-900">log in instead</Link>.
          </span>
        </div>
      );
    }
    if (lrnStatus === "pendingReview") {
      return (
        <div className="flex items-start gap-2.5 bg-gradient-to-b from-red-50 to-red-100/40 border border-red-200/90 border-b-[3px] border-b-red-300 rounded-xl p-3.5 text-xs text-red-700 shadow-[0_4px_10px_rgba(239,68,68,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-600" />
          <span className="leading-relaxed">
            This LRN already has a registration awaiting SSLG Adviser review. You cannot register again with this LRN.
          </span>
        </div>
      );
    }
    if (lrnStatus === "inMasterlist") {
      return (
        <div className="flex items-start gap-2.5 bg-gradient-to-b from-emerald-50 to-emerald-100/40 border border-emerald-200/90 border-b-[3px] border-b-emerald-300 rounded-xl p-3.5 text-xs text-emerald-800 shadow-[0_4px_10px_rgba(16,185,129,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <CheckCircle size={16} className="mt-0.5 shrink-0 text-emerald-600" />
          <span className="leading-relaxed">
            LRN found in the <strong>Student Masterlist</strong>. Enter your details exactly as
            enrolled — full name, grade level, section, gender, and birthdate. Exact matches are approved
            automatically; any mismatch prevents registration.
          </span>
        </div>
      );
    }
    if (lrnStatus === "notFound") {
      return (
        <div className="flex items-start gap-2.5 bg-gradient-to-b from-amber-50 to-amber-100/40 border border-amber-200/90 border-b-[3px] border-b-amber-300 rounded-xl p-3.5 text-xs text-amber-800 shadow-[0_4px_10px_rgba(245,158,11,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
          <span className="leading-relaxed">
            Your LRN was not found in the system or the Student Masterlist. You may still
            register, but your account will <strong>wait for SSLG Adviser verification</strong>.
          </span>
        </div>
      );
    }
    if (lrnStatus === "error") {
      return (
        <div className="flex items-start gap-2.5 bg-gradient-to-b from-amber-50 to-amber-100/40 border border-amber-200/90 border-b-[3px] border-b-amber-300 rounded-xl p-3.5 text-xs text-amber-800 shadow-[0_4px_10px_rgba(245,158,11,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
          <span className="leading-relaxed">
            The system could not check this LRN right now. You can still submit — duplicate registrations are rejected automatically.
          </span>
        </div>
      );
    }
    return null;
  })();

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-gray-50 py-3 sm:py-5 lg:py-6 px-4 sm:px-6 lg:px-8 flex flex-col justify-center">
      <div className="w-full max-w-5xl mx-auto">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="w-full"
        >
          {/* ── Page Header ────────────────────────────────────── */}
          <div className="mb-3.5 sm:mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-white border border-gray-200 shadow-[0_3px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,1)] flex items-center justify-center p-1.5 shrink-0 border-b-[2.5px] border-b-gray-300">
                <img src={cnnhsLogo} alt="" className="w-full h-full object-contain rounded-full" />
              </div>
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider block" style={{ color: "#5C0102" }}>
                  Learner Enrollment
                </span>
                <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight leading-tight">
                  Student Registration
                </h1>
              </div>
            </div>

            {/* ── IMPORTANT INSTRUCTION ──────────────────────────── */}
            <div className="mt-3.5 p-4 sm:p-5 rounded-2xl bg-gradient-to-b from-amber-50 to-amber-100/40 border border-amber-200/90 border-b-[3.5px] border-b-amber-300/80 shadow-[0_4px_14px_rgba(245,158,11,0.08),inset_0_1px_0_rgba(255,255,255,0.8)] flex items-start gap-3.5">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/30 border-b-[2px] border-b-amber-600/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] flex items-center justify-center shrink-0 mt-0.5 text-amber-900">
                <AlertCircle size={18} />
              </div>
              <div className="min-w-0">
                <div className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-amber-950 flex items-center gap-1.5 mb-1.5">
                  <span>IMPORTANT INSTRUCTION</span>
                </div>
                <p className="text-amber-950 text-sm sm:text-[15px] leading-relaxed">
                  <strong className="font-bold text-[#5C0102]">Enter your LRN first</strong>. The system will automatically check it as you type. If your LRN is in the Student Masterlist, your <strong className="font-bold text-gray-950">name, grade level, section, gender, and birthdate</strong> must match the records exactly for automatic approval. <strong className="font-bold text-[#5C0102]">Any mismatch will prevent automatic approval</strong>. If your LRN is not yet in the system or Student Masterlist, your registration will remain <strong className="font-bold text-amber-900">pending SSLG Adviser verification</strong>. You must also <strong className="font-bold text-[#5C0102]">verify your email address</strong> — we will send a one-time code, and registration cannot be submitted until it is verified. For security purposes, the system will not disclose which personal detail does not match.
                </p>
              </div>
            </div>
          </div>

          {/* ── Main Form Card ─────────────────────────────────── */}
          <div className="bg-white rounded-3xl border border-gray-200/80 shadow-[0_16px_40px_-8px_rgba(0,0,0,0.07),0_4px_16px_-4px_rgba(0,0,0,0.03),inset_0_1px_0_rgba(255,255,255,1)] border-b-[4px] border-b-gray-300 overflow-hidden relative">
            {/* Top decorative gradient line */}
            <div
              className="h-1.5 w-full"
              style={{ background: "linear-gradient(90deg, #5C0102, #8B0103, #6B0203)" }}
            />

            {/* Card Section Header */}
            <div
              className="px-6 sm:px-8 py-3.5 sm:py-4 border-b border-gray-100 flex items-center justify-between bg-gradient-to-r from-gray-50/90 via-white to-gray-50/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]"
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0 shadow-[0_3px_8px_rgba(92,1,2,0.3),inset_0_1px_0_rgba(255,255,255,0.3)] border border-white/20 border-b-[2px] border-b-black/20"
                  style={{ background: "linear-gradient(135deg, #5C0102 0%, #8B0103 100%)" }}
                >
                  <UserCheck size={18} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-gray-900 tracking-tight">
                    Personal Information
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5 font-medium">Fields marked with * are required</p>
                </div>
              </div>

              <div className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold text-gray-700 bg-white border border-gray-200 shadow-[0_2px_4px_rgba(0,0,0,0.03),inset_0_1px_0_rgba(255,255,255,0.9)] border-b-[2px] border-b-gray-300">
                <GraduationCap size={13} style={{ color: "#5C0102" }} />
                <span>Student Verification</span>
              </div>
            </div>

            <div className="p-5 sm:p-7 space-y-4 sm:space-y-4.5">
              {/* LRN — first field, checked against the system as you type */}
              <div className="space-y-1.5">
                <InputField
                  label="LRN (Learner Reference Number)"
                  field="lrn"
                  placeholder="12-digit LRN"
                  hint="Your LRN is checked against the system once all 12 digits are entered"
                  value={form.lrn}
                  onChange={update}
                  error={errors.lrn}
                />
                {lrnBanner}
              </div>

              {/* Name Fields — 3 columns */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
                <InputField
                  label="First Name"
                  field="firstName"
                  placeholder="e.g. Maria"
                  value={form.firstName}
                  onChange={update}
                  error={errors.firstName}
                />
                <InputField
                  label="Middle Name"
                  field="middleName"
                  placeholder="e.g. Cruz"
                  required={false}
                  hint={masterHasNoMiddleName ? "Not on your masterlist record" : "Optional"}
                  value={form.middleName}
                  onChange={update}
                  error={errors.middleName}
                  disabled={masterHasNoMiddleName}
                />
                <InputField
                  label="Last Name"
                  field="lastName"
                  placeholder="e.g. Santos"
                  value={form.lastName}
                  onChange={update}
                  error={errors.lastName}
                />
              </div>

              {/* Section, Grade Level, Gender, Birthdate — one line on
                  desktop (145 adds Section first), two columns on tablets */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
                {/* 145: the class section (e.g. "Sampaguita", "Section A").
                    Free-text like the masterlist's SECTION column; when the
                    masterlist holds one for this LRN it is prefilled and
                    locked — that value is the official record. */}
                <InputField
                  label="Section"
                  field="section"
                  placeholder="e.g. Sampaguita"
                  hint={masterHasSection ? "From your Student Masterlist record" : "Your class or section name"}
                  value={form.section}
                  onChange={update}
                  error={errors.section}
                  disabled={masterHasSection}
                />

                <div>
                  <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
                    Grade Level <span className="text-red-500 font-bold ml-0.5">*</span>
                  </label>
                  <select
                    value={form.gradeLevel}
                    onChange={(e) => update("gradeLevel", e.target.value)}
                    className={`w-full px-3.5 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
                      errors.gradeLevel
                        ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100"
                        : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
                    }`}
                  >
                    <option value="">Select grade level</option>
                    {GRADE_LEVELS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                  {errors.gradeLevel && (
                    <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
                      <AlertCircle size={14} className="shrink-0" /> {errors.gradeLevel}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
                    Gender <span className="text-red-500 font-bold ml-0.5">*</span>
                  </label>
                  <select
                    value={form.gender}
                    onChange={(e) => update("gender", e.target.value)}
                    className={`w-full px-3.5 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
                      errors.gender
                        ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100"
                        : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
                    }`}
                  >
                    <option value="">Select gender</option>
                    {GENDERS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                  {errors.gender && (
                    <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
                      <AlertCircle size={14} className="shrink-0" /> {errors.gender}
                    </p>
                  )}
                </div>

                <BirthdateField
                  label="Birthdate"
                  value={form.birthdate}
                  onChange={(v) => update("birthdate", v)}
                  error={errors.birthdate}
                />
              </div>

              {/* Locked MASTER-02 rule: details must match the masterlist exactly */}
              {mismatch && (
                <div className="flex items-start gap-2.5 bg-gradient-to-b from-red-50 to-red-100/40 border border-red-200 border-b-[2.5px] border-b-red-400 rounded-xl p-3 text-xs sm:text-sm text-red-700 shadow-[0_2px_6px_rgba(239,68,68,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
                  <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-600" />
                  <span className="leading-relaxed font-medium">
                    Your details do not match the Student Masterlist record for this LRN.
                    Registration cannot continue until all details match.
                  </span>
                </div>
              )}

              {/* ── Account Details Section ──────────────────────── */}
              <div className="pt-4 border-t border-gray-100">
                <div className="flex items-center gap-2.5 mb-3">
                  <div
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-white shrink-0 shadow-[0_2px_6px_rgba(92,1,2,0.25),inset_0_1px_0_rgba(255,255,255,0.3)] border border-white/20 border-b-[2px] border-b-black/20"
                    style={{ background: "linear-gradient(135deg, #5C0102 0%, #8B0103 100%)" }}
                  >
                    <Lock size={14} />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-gray-900 tracking-tight">Account Credentials</h3>
                    <p className="text-xs text-gray-500 font-medium">Used for signing in and voter access</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
                  {/* Email verification (142): a code is emailed to this
                      address and must be verified before submitting. */}
                  <div className="space-y-2">
                    <InputField
                      label="Email Address"
                      field="email"
                      type="email"
                      placeholder="your.email@example.com"
                      hint={
                        emailVerified
                          ? undefined
                          : codeSentTo
                            ? "Enter the code we emailed you below"
                            : "We'll email a one-time verification code to this address"
                      }
                      value={form.email}
                      onChange={update}
                      error={errors.email}
                    />
                    {/* Domain deliverability verdict (lib/emailDomain) —
                        "unknown"/idle stay silent: the OTP is the real gate. */}
                    {domainStatus === "checking" && (
                      <p className="text-xs text-gray-500 flex items-center gap-1.5 font-medium">
                        <span className="w-3 h-3 border-2 border-gray-300 border-t-gray-500 rounded-full animate-spin shrink-0" />
                        Checking that this email domain can receive mail...
                      </p>
                    )}
                    {domainStatus === "bad" && (
                      <p className="text-xs text-red-600 font-semibold flex items-start gap-1">
                        <AlertCircle size={13} className="shrink-0 mt-0.5" />
                        This email domain cannot receive mail — check for typos (e.g. "gmail.com", not "gmial.com").
                      </p>
                    )}
                    {domainStatus === "ok" && (
                      <p className="text-xs text-emerald-600 font-semibold flex items-center gap-1">
                        <CheckCircle size={13} className="shrink-0" />
                        This email domain can receive mail.
                      </p>
                    )}
                    {/* Live "already registered?" verdict (143) — free/error
                        stay silent: the Send-click 409 is the next layer. */}
                    {emailRegisteredStatus === "checking" && (
                      <p className="text-xs text-gray-500 flex items-center gap-1.5 font-medium">
                        <span className="w-3 h-3 border-2 border-gray-300 border-t-gray-500 rounded-full animate-spin shrink-0" />
                        Checking that this email is not yet registered...
                      </p>
                    )}
                    {emailRegisteredStatus === "registered" && (
                      <p className="text-xs text-red-600 font-semibold flex items-start gap-1">
                        <AlertCircle size={13} className="shrink-0 mt-0.5" />
                        <span>
                          This email is already registered. Please{" "}
                          <Link to="/login" className="underline hover:text-red-800">log in instead</Link>{" "}
                          or use a different email.
                        </span>
                      </p>
                    )}
                    {emailVerified ? (
                      <div className="flex items-start gap-2.5 bg-gradient-to-b from-emerald-50 to-emerald-100/40 border border-emerald-200/90 border-b-[3px] border-b-emerald-300 rounded-xl p-3 text-xs text-emerald-800 shadow-[0_2px_6px_rgba(16,185,129,0.06),inset_0_1px_0_rgba(255,255,255,0.8)]">
                        <MailCheck size={16} className="mt-0.5 shrink-0 text-emerald-600" />
                        <span className="leading-relaxed">
                          <strong className="font-bold">Email verified.</strong> This address is ready for registration.
                        </span>
                      </div>
                    ) : isSupabaseConfigured ? (
                      <div className="rounded-xl border border-gray-200/90 bg-gray-50/60 p-3 space-y-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]">
                        <button
                          type="button"
                          onClick={handleSendCode}
                          disabled={!emailValid || sendingCode || resendIn > 0 || domainStatus === "bad" || emailRegisteredStatus === "registered"}
                          className="w-full py-2 rounded-lg text-xs font-bold text-gray-700 bg-white border border-gray-300 border-b-[2.5px] border-b-gray-400 transition-all duration-150 hover:bg-gray-50 active:translate-y-[1px] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:translate-y-0 cursor-pointer"
                        >
                          {sendingCode
                            ? "Sending Code..."
                            : resendIn > 0
                              ? `Resend Code (${cooldownLabel})`
                              : codeSentTo
                                ? "Resend Code"
                                : "Send Verification Code"}
                        </button>
                        {codeSentTo && (
                          <>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={emailCode}
                                onChange={(e) => setEmailCode(e.target.value.toUpperCase())}
                                placeholder="Enter the code from your email"
                                maxLength={8}
                                aria-label="Email verification code"
                                className="min-w-0 flex-1 px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold tracking-[0.2em] uppercase outline-none border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-white text-gray-900 placeholder:text-gray-400 placeholder:tracking-normal placeholder:font-medium focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10"
                              />
                              <button
                                type="button"
                                onClick={handleVerifyCode}
                                disabled={!emailCode.trim() || verifyingCode}
                                className="shrink-0 px-4 py-2 rounded-lg text-xs font-bold text-white transition-all duration-150 hover:brightness-105 active:translate-y-[1px] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:translate-y-0 shadow-[0_2px_6px_rgba(92,1,2,0.25),inset_0_1px_0_rgba(255,255,255,0.25)] border-b-[2.5px] border-b-[#380001] cursor-pointer"
                                style={{ background: "linear-gradient(135deg, #5C0102 0%, #7A0103 100%)" }}
                              >
                                {verifyingCode ? "Verifying..." : "Verify"}
                              </button>
                            </div>
                            <p className="text-[11px] text-gray-500 font-medium leading-relaxed">
                              Code sent to <strong className="text-gray-700">{codeSentTo}</strong> — valid for 15 minutes. Check your spam folder too.
                            </p>
                          </>
                        )}
                        {codeError && (
                          <p className="text-xs text-red-600 font-semibold flex items-center gap-1">
                            <AlertCircle size={13} className="shrink-0" /> {codeError}
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>

                  <div>
                    <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
                      Password <span className="text-red-500 font-bold ml-0.5">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? "text" : "password"}
                        value={form.password}
                        onChange={(e) => update("password", e.target.value)}
                        placeholder="Min. 6 characters"
                        className={`w-full pl-3.5 pr-10 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
                          errors.password
                            ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100"
                            : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-1 cursor-pointer"
                        tabIndex={-1}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {errors.password && (
                      <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
                        <AlertCircle size={14} className="shrink-0" /> {errors.password}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs sm:text-[13px] font-bold text-gray-800 tracking-wide mb-1.5">
                      Confirm Password <span className="text-red-500 font-bold ml-0.5">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showConfirmPassword ? "text" : "password"}
                        value={form.confirmPassword}
                        onChange={(e) => update("confirmPassword", e.target.value)}
                        placeholder="Re-enter password"
                        className={`w-full pl-3.5 pr-10 py-2.5 rounded-xl text-sm sm:text-[15px] font-medium transition-all duration-200 outline-none ${
                          errors.confirmPassword
                            ? "border border-red-400 border-b-[2.5px] border-b-red-500 bg-red-50/20 text-gray-900 shadow-[0_2px_6px_rgba(239,68,68,0.08),inset_0_1px_1px_rgba(255,255,255,0.8)] focus:ring-4 focus:ring-red-100"
                            : "border border-gray-200/90 border-b-[2.5px] border-b-gray-300 bg-gray-50/70 text-gray-900 focus:bg-white focus:border-[#5C0102] focus:border-b-[#5C0102] focus:ring-4 focus:ring-[#5C0102]/10 focus:shadow-[0_4px_12px_rgba(92,1,2,0.08),inset_0_1px_0_rgba(255,255,255,1)]"
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-1 cursor-pointer"
                        tabIndex={-1}
                        aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                      >
                        {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {errors.confirmPassword && (
                      <p className="text-xs sm:text-sm text-red-600 mt-1.5 flex items-center gap-1 font-semibold">
                        <AlertCircle size={14} className="shrink-0" /> {errors.confirmPassword}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Submit CTA */}
              <button
                type="button"
                onClick={handleSubmit}
                disabled={loading || lrnBlocked}
                className="w-full py-3 sm:py-3.5 text-white rounded-xl text-sm sm:text-base font-extrabold transition-all duration-150 hover:brightness-105 active:translate-y-[2px] active:border-b-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:translate-y-0 disabled:active:border-b-[3.5px] flex items-center justify-center gap-2 shadow-[0_6px_16px_rgba(92,1,2,0.25),inset_0_1px_0_rgba(255,255,255,0.25)] border-b-[3.5px] border-b-[#380001] cursor-pointer"
                style={{ background: "linear-gradient(135deg, #5C0102 0%, #7A0103 100%)" }}
              >
                {loading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Submitting Registration...</span>
                  </>
                ) : (
                  "Submit Registration"
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
      {submitConfirm.dialog}
    </div>
  );
}
