// RegisterPage.test.tsx
// =============================================================
// RTL over the REAL RegisterPage component inside the vitest jsdom
// harness.  The supabase modules are mocked so the tests never hit
// the network, and useConfirm is mocked to auto-confirm (the repo
// pattern used by StudentProfile/AdminCandidates tests).
//
// Covers the LRN-first redesign (REG-LRN-01):
//  - field order: LRN -> Name row -> Grade/Gender/Birthdate row
//  - approved LRN   -> blocked (banner + disabled submit, no insert)
//  - masterlist LRN -> locked exact-match rule: mismatch blocks the
//    registration before anything is stored, exact match auto-approves
//  - unknown LRN    -> submits and waits for SSLG Adviser review
// =============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import RegisterPage from "./RegisterPage";

const {
  mockSetStudents,
  mockAddLog,
  mockNavigate,
  mockRegisterStudentDirect,
  mockCheckLrnRegistration,
  mockGetMasterlistRecord,
  mockSendRegistrationEmailCode,
  mockVerifyRegistrationEmail,
  mockCheckEmailDomain,
  mockCheckEmailRegistration,
  mockConfirm,
} = vi.hoisted(() => ({
  mockSetStudents: vi.fn(),
  mockAddLog: vi.fn(),
  mockNavigate: vi.fn(),
  mockRegisterStudentDirect: vi.fn(),
  mockCheckLrnRegistration: vi.fn(),
  mockGetMasterlistRecord: vi.fn(),
  mockSendRegistrationEmailCode: vi.fn(),
  mockVerifyRegistrationEmail: vi.fn(),
  mockCheckEmailDomain: vi.fn(),
  mockCheckEmailRegistration: vi.fn(),
  mockConfirm: vi.fn(),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock("../context/AppContext", () => ({
  useApp: () => ({ students: [], setStudents: mockSetStudents, addLog: mockAddLog }),
}));

vi.mock("../lib/supabase", () => ({
  supabase: null,
  isSupabaseConfigured: true,
}));

// Keep the REAL matchesMasterlistRecord — only the network helpers are mocked.
vi.mock("../lib/supabaseData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/supabaseData")>();
  return {
    ...actual,
    registerStudentDirect: mockRegisterStudentDirect,
    checkLrnRegistration: mockCheckLrnRegistration,
    getMasterlistRecord: mockGetMasterlistRecord,
    sendRegistrationEmailCode: mockSendRegistrationEmailCode,
    verifyRegistrationEmail: mockVerifyRegistrationEmail,
    checkEmailRegistration: mockCheckEmailRegistration,
  };
});

vi.mock("../lib/useConfirm", () => ({
  useConfirm: () => ({ confirm: mockConfirm, dialog: null }),
}));

// The domain deliverability check must never hit the real network — the
// DNS-over-HTTPS resolver is mocked; extractEmailDomain stays REAL so the
// effect's format gating is exercised.
vi.mock("../lib/emailDomain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/emailDomain")>();
  return {
    ...actual,
    checkEmailDomainDeliverable: mockCheckEmailDomain,
  };
});

const LRN = "123456789012";

const MASTER_RECORD = {
  id: "m-1",
  first_name: "Maria",
  middle_name: "Cruz",
  last_name: "Santos",
  birthdate: "2012-05-01",
  grade_level: "Grade 7",
  gender: "Female",
  // 145: the SECTION column rides along since 036 — when non-blank it
  // prefills and locks the form's Section input and joins the match rule.
  section: "Sampaguita",
};

function renderPage() {
  return render(
    <MemoryRouter>
      <RegisterPage />
    </MemoryRouter>,
  );
}

function typeLrn(value = LRN) {
  fireEvent.change(screen.getByPlaceholderText("12-digit LRN"), { target: { value } });
}

// The birthdate is three dropdowns (month / day / year) sized to fit the date.
function setBirthdate(ymd: string) {
  const [year, month, day] = ymd.split("-").map((part) => String(parseInt(part, 10)));
  fireEvent.change(screen.getByLabelText("Birth month"), { target: { value: month } });
  fireEvent.change(screen.getByLabelText("Birth day"), { target: { value: day } });
  fireEvent.change(screen.getByLabelText("Birth year"), { target: { value: year } });
}

function fillRegistrationForm(overrides: Record<string, string> = {}) {
  const v = {
    firstName: "Maria",
    middleName: "Cruz",
    lastName: "Santos",
    grade: "Grade 7",
    section: "Sampaguita",
    gender: "Female",
    birthdate: "2012-05-01",
    email: "maria.santos@cnnhs.edu",
    password: "secret123",
    ...overrides,
  };
  fireEvent.change(screen.getByPlaceholderText("e.g. Maria"), { target: { value: v.firstName } });
  fireEvent.change(screen.getByPlaceholderText("e.g. Cruz"), { target: { value: v.middleName } });
  fireEvent.change(screen.getByPlaceholderText("e.g. Santos"), { target: { value: v.lastName } });
  fireEvent.change(screen.getByPlaceholderText("e.g. Sampaguita"), { target: { value: v.section } });
  const selects = screen.getAllByRole("combobox");
  fireEvent.change(selects[0], { target: { value: v.grade } });
  fireEvent.change(selects[1], { target: { value: v.gender } });
  setBirthdate(v.birthdate);
  fireEvent.change(screen.getByPlaceholderText("your.email@example.com"), {
    target: { value: v.email },
  });
  fireEvent.change(screen.getByPlaceholderText("Min. 6 characters"), {
    target: { value: v.password },
  });
  fireEvent.change(screen.getByPlaceholderText("Re-enter password"), {
    target: { value: v.password },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockConfirm.mockResolvedValue(true);
  // Default: every typed domain resolves as deliverable — the individual
  // tests that exercise the "bad" or "unknown" verdicts override this.
  mockCheckEmailDomain.mockResolvedValue(true);
  // Default: no typed email is registered yet — the tests that exercise the
  // live "already registered?" banner override this.
  mockCheckEmailRegistration.mockResolvedValue({ inStudents: false, inStaff: false });
});

// Drive the email-verification UI (142) through its happy path: Send ->
// code input appears -> type the code -> Verify -> green badge.  Every
// submit-path test must run this first — the form refuses to submit an
// unverified address.
async function verifyEmail() {
  mockSendRegistrationEmailCode.mockResolvedValue(undefined);
  mockVerifyRegistrationEmail.mockResolvedValue(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Send Verification Code" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Email verification code")).toBeInTheDocument(),
  );
  fireEvent.change(screen.getByLabelText("Email verification code"), {
    target: { value: "ABCD2345" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify" }));
  await waitFor(() => expect(screen.getByText(/Email verified/i)).toBeInTheDocument());
}

describe("RegisterPage (LRN-first redesign)", () => {
  it("renders LRN first, then the name row, then section/grade/gender/birthdate in one row", () => {
    renderPage();

    const lrn = screen.getByPlaceholderText("12-digit LRN");
    const firstName = screen.getByPlaceholderText("e.g. Maria");
    const grade = screen.getAllByRole("combobox")[0];
    const gender = screen.getAllByRole("combobox")[1];
    const birthdate = screen.getByLabelText("Birth month");
    const section = screen.getByPlaceholderText("e.g. Sampaguita");

    // LRN -> Name row -> Section/Grade/Gender/Birthdate row (document order)
    expect(lrn.compareDocumentPosition(firstName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const nameRow = firstName.closest('[class*="sm:grid-cols-3"]');
    const detailRow = grade.closest('[class*="lg:grid-cols-4"]');
    expect(nameRow).toBeTruthy();
    expect(detailRow).toBeTruthy();
    expect(nameRow).not.toBe(detailRow);
    expect(nameRow!.compareDocumentPosition(detailRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lrn.compareDocumentPosition(nameRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Section sits LEFT of Grade Level (145 placement), and the four fields
    // share the one-line row (4 columns on desktop).
    expect(detailRow!.className).toContain("lg:grid-cols-4");
    expect(detailRow!.children.length).toBe(4);
    expect(section.compareDocumentPosition(grade) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(detailRow!.contains(section)).toBe(true);
    expect(detailRow!.contains(gender)).toBe(true);
    expect(detailRow!.contains(birthdate)).toBe(true);
  });

  it("only offers birth years inside the 5-100 year age window", () => {
    renderPage();

    const year = screen.getByLabelText("Birth year") as HTMLSelectElement;
    const values = Array.from(year.options)
      .map((o) => o.value)
      .filter(Boolean)
      .map(Number);
    const currentYear = new Date().getFullYear();

    // Newest first, five years back at the top, one hundred years back at the
    // bottom — recent and future dates are never offered.
    expect(Math.max(...values)).toBe(currentYear - 5);
    expect(Math.min(...values)).toBe(currentYear - 100);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
  });

  it("limits the day options to the selected month's length (leap years included)", () => {
    renderPage();

    const month = screen.getByLabelText("Birth month") as HTMLSelectElement;
    const year = screen.getByLabelText("Birth year") as HTMLSelectElement;
    const day = screen.getByLabelText("Birth day") as HTMLSelectElement;
    const dayCount = () => Array.from(day.options).filter((o) => o.value !== "").length;

    fireEvent.change(month, { target: { value: "2" } }); // February
    fireEvent.change(year, { target: { value: "2021" } }); // non-leap
    expect(dayCount()).toBe(28);
    fireEvent.change(year, { target: { value: "2020" } }); // leap year
    expect(dayCount()).toBe(29);
  });

  it("blocks registration when the birthdate falls inside the last 5 years", () => {
    // Pin "today" so the under-5 scenario is deterministic (on the real
    // Dec 31 the dropdown cannot even offer an under-5 date).
    vi.useFakeTimers({ now: new Date(2026, 10, 9) });
    try {
      mockCheckLrnRegistration.mockResolvedValue({
        inStudents: false,
        studentStatus: null,
        inMasterlist: false,
      });

      renderPage();
      typeLrn();

      // Late in the oldest offered year (currentYear - 5): selectable in the
      // dropdown, but the exact date is still under the 5-year age floor.
      fillRegistrationForm({ birthdate: "2021-12-15" });
      fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

      expect(screen.getByText(/dates within the last 5 years are not allowed/i)).toBeInTheDocument();
      expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks registration when the LRN is already approved", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: true,
      studentStatus: "approved",
      inMasterlist: false,
    });

    renderPage();
    typeLrn();

    await waitFor(
      () => expect(screen.getByText(/already registered and approved/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );
    expect(screen.getByRole("button", { name: "Submit Registration" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
  });

  it("blocks submission when the LRN is in the masterlist but the details do not match", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: true,
    });
    mockGetMasterlistRecord.mockResolvedValue(MASTER_RECORD);

    renderPage();
    typeLrn();
    await waitFor(
      () => expect(screen.getByText(/LRN found in the/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );

    fillRegistrationForm({ grade: "Grade 8" }); // wrong grade level on purpose
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() =>
      expect(screen.getByText(/do not match the Student Masterlist record/i)).toBeInTheDocument(),
    );
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("registers and auto-approves on an exact masterlist match", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: true,
    });
    mockGetMasterlistRecord.mockResolvedValue(MASTER_RECORD);
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-1",
      firstName: "Maria",
      middleName: "Cruz",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      status: "approved",
      registeredAt: "2026-10-27",
    });

    renderPage();
    typeLrn();
    await waitFor(
      () => expect(screen.getByText(/LRN found in the/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );

    fillRegistrationForm();
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
    expect(mockRegisterStudentDirect).toHaveBeenCalledWith({
      firstName: "Maria",
      middleName: "Cruz",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      section: "Sampaguita",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      password: "secret123",
    });
    expect(await screen.findByText("Registration Submitted!")).toBeInTheDocument();
    expect(screen.getByText(/automatically approved/i)).toBeInTheDocument();
  });

  it("requires a Section before the registration can be submitted (145)", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });

    renderPage();
    typeLrn();
    await screen.findByText(/not found in the system or the Student Masterlist/i, {}, { timeout: 2000 });

    fillRegistrationForm({ section: "" });
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    expect(screen.getByText("Section is required.")).toBeInTheDocument();
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("prefills and locks the Section input when the masterlist holds one (145)", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: true,
    });
    mockGetMasterlistRecord.mockResolvedValue(MASTER_RECORD);
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-145",
      firstName: "Maria",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      section: "Sampaguita",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      status: "approved",
      registeredAt: "2026-11-28",
    });

    renderPage();
    typeLrn();
    await waitFor(
      () => expect(screen.getByText(/LRN found in the/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );

    // The masterlist's section is the official record: the input carries it,
    // is disabled, and explains where the value came from.
    const section = screen.getByPlaceholderText("e.g. Sampaguita") as HTMLInputElement;
    expect(section.value).toBe("Sampaguita");
    expect(section).toBeDisabled();
    expect(screen.getByText(/From your Student Masterlist record/i)).toBeInTheDocument();

    fillRegistrationForm();
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
    expect(mockRegisterStudentDirect).toHaveBeenCalledWith(
      expect.objectContaining({ section: "Sampaguita" }),
    );
    expect(await screen.findByText("Registration Submitted!")).toBeInTheDocument();
    expect(screen.getByText(/automatically approved/i)).toBeInTheDocument();
  });

  it("keeps the Section input editable when the masterlist row has no section (145)", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: true,
    });
    mockGetMasterlistRecord.mockResolvedValue({ ...MASTER_RECORD, section: null });
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-146",
      firstName: "Maria",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      section: "Sampaguita",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      status: "approved",
      registeredAt: "2026-11-28",
    });

    renderPage();
    typeLrn();
    await waitFor(
      () => expect(screen.getByText(/LRN found in the/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );

    // No section on the sheet -> the field stays free (still required) and
    // the typed value is accepted; the match rule ignores the blank section.
    const section = screen.getByPlaceholderText("e.g. Sampaguita") as HTMLInputElement;
    expect(section).not.toBeDisabled();

    fillRegistrationForm();
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
    expect(mockRegisterStudentDirect).toHaveBeenCalledWith(
      expect.objectContaining({ section: "Sampaguita" }),
    );
    expect(await screen.findByText("Registration Submitted!")).toBeInTheDocument();
    expect(screen.getByText(/automatically approved/i)).toBeInTheDocument();
  });

  it("locks the Middle Name input when the masterlist record has no middle name", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: true,
    });
    mockGetMasterlistRecord.mockResolvedValue({ ...MASTER_RECORD, middle_name: null });
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-3",
      firstName: "Maria",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      status: "approved",
      registeredAt: "2026-10-27",
    });

    renderPage();
    typeLrn();
    await waitFor(
      () => expect(screen.getByText(/LRN found in the/i)).toBeInTheDocument(),
      { timeout: 2000 },
    );

    // No middle name on the masterlist record -> the input is disabled and
    // explains why, while the other name fields stay editable.
    const middleName = screen.getByPlaceholderText("e.g. Cruz") as HTMLInputElement;
    expect(middleName).toBeDisabled();
    expect(screen.getByText(/Not on your masterlist record/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g. Maria")).not.toBeDisabled();
    expect(screen.getByPlaceholderText("e.g. Santos")).not.toBeDisabled();

    // An exact match without a middle name still registers and auto-approves.
    fillRegistrationForm({ middleName: "" });
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
    expect(mockRegisterStudentDirect).toHaveBeenCalledWith(
      expect.objectContaining({ middleName: undefined, firstName: "Maria", lastName: "Santos" }),
    );
    expect(await screen.findByText("Registration Submitted!")).toBeInTheDocument();
    expect(screen.getByText(/automatically approved/i)).toBeInTheDocument();
  });

  it("submits as pending for SSLG Adviser review when the LRN is not in the system", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-2",
      firstName: "Juan",
      lastName: "Dela Cruz",
      gradeLevel: "Grade 8",
      gender: "Male",
      birthdate: "2011-03-15",
      lrn: LRN,
      email: "juan.delacruz@cnnhs.edu",
      status: "pending",
      registeredAt: "2026-10-27",
    });

    renderPage();
    typeLrn();

    const banner = await screen.findByText(
      /not found in the system or the Student Masterlist/i,
      {},
      { timeout: 2000 },
    );
    expect(banner).toBeInTheDocument();

    fillRegistrationForm({
      firstName: "Juan",
      lastName: "Dela Cruz",
      grade: "Grade 8",
      gender: "Male",
      birthdate: "2011-03-15",
      email: "juan.delacruz@cnnhs.edu",
    });
    await verifyEmail();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Registration Submitted!")).toBeInTheDocument();
    expect(screen.getByText(/awaiting SSLG Adviser review/i)).toBeInTheDocument();
  });

  it("blocks submission until the email address is verified (142)", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });

    renderPage();
    typeLrn();
    await screen.findByText(/not found in the system or the Student Masterlist/i, {}, { timeout: 2000 });

    fillRegistrationForm();
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));

    expect(screen.getByText(/verify this email address with the code/i)).toBeInTheDocument();
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("sends a code to the typed email and surfaces send failures verbatim", async () => {
    renderPage();

    // Send button stays disabled until the address is well-formed.
    const send = () => screen.getByRole("button", { name: "Send Verification Code" });
    expect(send()).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("your.email@example.com"), {
      target: { value: "not-an-email" },
    });
    expect(send()).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("your.email@example.com"), {
      target: { value: "maria.santos@cnnhs.edu" },
    });
    expect(send()).toBeEnabled();

    mockSendRegistrationEmailCode.mockRejectedValueOnce(
      new Error("This email is already registered. Please log in instead or use a different email."),
    );
    fireEvent.click(send());
    await waitFor(() =>
      expect(screen.getByText(/already registered/i)).toBeInTheDocument(),
    );
    expect(mockSendRegistrationEmailCode).toHaveBeenCalledWith("maria.santos@cnnhs.edu");
    expect(screen.queryByLabelText("Email verification code")).toBeNull();
  });

  it("rejects a wrong code, then accepts the right one and unblocks submission", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });
    mockRegisterStudentDirect.mockResolvedValue({
      id: "s-9",
      firstName: "Maria",
      lastName: "Santos",
      gradeLevel: "Grade 7",
      gender: "Female",
      birthdate: "2012-05-01",
      lrn: LRN,
      email: "maria.santos@cnnhs.edu",
      status: "pending",
      registeredAt: "2026-10-27",
    });

    renderPage();
    typeLrn();
    await screen.findByText(/not found in the system or the Student Masterlist/i, {}, { timeout: 2000 });
    fillRegistrationForm();

    mockSendRegistrationEmailCode.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Send Verification Code" }));
    const codeInput = await screen.findByLabelText("Email verification code");
    fireEvent.change(codeInput, { target: { value: "WRONG123" } });

    mockVerifyRegistrationEmail.mockRejectedValueOnce(new Error("Invalid or expired verification code"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() =>
      expect(screen.getByText(/Invalid or expired verification code/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Email verified/i)).toBeNull();

    mockVerifyRegistrationEmail.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(screen.getByText(/Email verified/i)).toBeInTheDocument());
    expect(mockVerifyRegistrationEmail).toHaveBeenCalledWith("maria.santos@cnnhs.edu", "WRONG123");

    // Verified -> the validation error is gone and the submit proceeds.
    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));
    await waitFor(() => expect(mockRegisterStudentDirect).toHaveBeenCalledTimes(1));
  });

  it("resets the verification when the email address is edited", async () => {
    renderPage();
    fillRegistrationForm();
    await verifyEmail();

    // Any edit to the address voids the verification — a new code is needed.
    fireEvent.change(screen.getByPlaceholderText("your.email@example.com"), {
      target: { value: "maria.santos2@cnnhs.edu" },
    });
    expect(screen.queryByText(/Email verified/i)).toBeNull();
    expect(screen.queryByLabelText("Email verification code")).toBeNull();
    // The cooldown still runs (label flips to Resend) and the button waits.
    expect(screen.getByText(/Resend Code \(/)).toBeInTheDocument();
  });

  it("flags a non-existent email domain and blocks the code send and submission", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });
    mockCheckEmailDomain.mockResolvedValue(false); // NXDOMAIN / no mail records

    renderPage();
    typeLrn();
    await screen.findByText(/not found in the system or the Student Masterlist/i, {}, { timeout: 2000 });
    fillRegistrationForm({ email: "maria@gmial.com" });

    // The verdict lands after the 600ms domain-check debounce.
    await waitFor(
      () => expect(screen.getByText(/cannot receive mail/i)).toBeInTheDocument(),
      { timeout: 2500 },
    );
    expect(screen.getByRole("button", { name: "Send Verification Code" })).toBeDisabled();
    expect(mockSendRegistrationEmailCode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));
    expect(
      await screen.findByText(/This email domain cannot receive mail — check the address for typos\./i),
    ).toBeInTheDocument();
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
  });

  it("does not block when the domain lookup fails (unknown verdict)", async () => {
    mockCheckEmailDomain.mockResolvedValue(null); // offline / resolver blocked

    renderPage();
    fillRegistrationForm();

    // The check runs — and its "unknown" verdict renders no warning and
    // leaves the code send available (the emailed OTP is the real gate).
    await waitFor(
      () => expect(mockCheckEmailDomain).toHaveBeenCalledWith("maria.santos@cnnhs.edu"),
      { timeout: 2500 },
    );
    expect(screen.queryByText(/cannot receive mail/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Send Verification Code" })).toBeEnabled();
  });

  it("flags an already-registered student email as the address is typed (143)", async () => {
    mockCheckLrnRegistration.mockResolvedValue({
      inStudents: false,
      studentStatus: null,
      inMasterlist: false,
    });
    mockCheckEmailRegistration.mockResolvedValue({ inStudents: true, inStaff: false });

    renderPage();
    typeLrn();
    await screen.findByText(/not found in the system or the Student Masterlist/i, {}, { timeout: 2000 });
    fillRegistrationForm();

    // The verdict lands after the 600ms registered-check debounce.
    const banner = await waitFor(
      () => screen.getByText(/This email is already registered\./i),
      { timeout: 2500 },
    );
    expect(banner).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /log in instead/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send Verification Code" })).toBeDisabled();
    expect(mockSendRegistrationEmailCode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Submit Registration" }));
    expect(mockRegisterStudentDirect).not.toHaveBeenCalled();
  });

  it("flags an email already used by a staff account the same way (143)", async () => {
    mockCheckEmailRegistration.mockResolvedValue({ inStudents: false, inStaff: true });

    renderPage();
    fillRegistrationForm();

    await waitFor(
      () => expect(screen.getByText(/This email is already registered\./i)).toBeInTheDocument(),
      { timeout: 2500 },
    );
    expect(screen.getByRole("button", { name: "Send Verification Code" })).toBeDisabled();
  });
});
