import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminCandidates from "./AdminCandidates";
import type { Candidate } from "../../context/AppContext";

const {
  mockUseApp,
  mockConfirm,
  mockReviewCandidacyRpc,
  mockNotifyCandidacyReviewEmail,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockUseApp: vi.fn(),
  mockConfirm: vi.fn(),
  mockReviewCandidacyRpc: vi.fn(),
  mockNotifyCandidacyReviewEmail: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("../../lib/supabaseData", () => ({
  reviewCandidacyRpc: mockReviewCandidacyRpc,
  insertAuditLog: vi.fn(),
  notifyCandidacyReviewEmail: mockNotifyCandidacyReviewEmail,
}));

vi.mock("sonner", () => ({
  toast: { success: mockToastSuccess, error: mockToastError },
}));

// The confirm dialog is a generic utility with its own tests; these are about
// the page's filter behaviour, so no action ever needs confirming.  (With no
// implementation, mockConfirm resolves undefined — falsy, so confirmed
// actions early-return exactly as before.  The emailer tests below flip it
// to resolve true.)
vi.mock("../../lib/useConfirm", () => ({
  useConfirm: () => ({ confirm: mockConfirm, dialog: null }),
}));

vi.mock("../../context/AppContext", async () => {
  const actual = await vi.importActual<typeof import("../../context/AppContext")>("../../context/AppContext");
  return { ...actual, useApp: () => mockUseApp() };
});

function candidate(status: Candidate["status"], id: string, name: string): Candidate {
  return {
    id,
    surname: name,
    givenName: "Test",
    gradeLevel: "12",
    position: "President",
    gender: "Male",
    dateOfBirth: "2010-05-01",
    age: 16,
    email: `${id}@cnnhs.edu`,
    mobileNumber: "09171234567",
    homeAddress: "Daet, Camarines Norte",
    documents: {
      applicationForm: true,
      introductoryProfile: true,
    },
    status,
    submittedAt: "2026-01-15",
    votes: 0,
    studentId: `student-${id}`,
  };
}

/** A pending candidate with an explicit office and party, for order assertions. */
function rosterCandidate(
  id: string,
  givenName: string,
  surname: string,
  position: string,
  party?: string,
): Candidate {
  return { ...candidate("pending", id, surname), givenName, position, partyAffiliation: party };
}

/** Every expanded panel's member rows, in document order, as "Given Surname". */
function memberNames(): string[] {
  return Array.from(document.querySelectorAll("tbody tr")).map(
    (row) => row.querySelector("td .font-medium")?.textContent ?? "",
  );
}

/** Expands every party panel (header buttons carry the member count). */
async function expandAllPanels(user: ReturnType<typeof userEvent.setup>) {
  for (const header of screen.getAllByRole("button").filter((b) => /member/.test(b.textContent ?? ""))) {
    await user.click(header);
  }
}

/** Reports the current URL so tests can assert on the deep-link param. */
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(url = "/admin/candidates") {
  const utils = render(
    <MemoryRouter initialEntries={[url]}>
      <AdminCandidates />
      <LocationProbe />
    </MemoryRouter>,
  );
  // member rows live inside the collapsed party panel — open it
  return utils;
}

/** Expands the (single) party panel so member rows are rendered. */
async function expandParties(user: ReturnType<typeof userEvent.setup>) {
  for (const party of screen.getAllByRole("button", { name: /Independent/ })) {
    await user.click(party);
  }
}

/** The status filter chips are the buttons with capitalized labels. */
function chip(name: RegExp) {
  return screen.getByRole("button", { name });
}

function isActive(button: HTMLElement) {
  // active chips switch to white-on-maroon; inactive ones stay gray
  return button.className.includes("text-white");
}

describe("AdminCandidates status filter deep links", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseApp.mockReturnValue({
      currentUser: {
        id: "1",
        name: "Screening Commissioner",
        role: "admin",
        commissionerRole: "screening_validation",
      },
      candidates: [
        candidate("pending", "1", "Pending Applicant"),
        candidate("approved", "2", "Approved Applicant"),
      ],
      setCandidates: vi.fn(),
      electionPeriod: {},
      addLog: vi.fn(),
      insertNotification: vi.fn(),
      students: [],
    });
  });

  it("opens on All when there is no filter param", async () => {
    const user = userEvent.setup();
    renderPage();
    await expandParties(user);

    expect(isActive(chip(/^all$/i))).toBe(true);
    expect(isActive(chip(/^pending$/i))).toBe(false);
    expect(screen.getByText(/Pending Applicant/)).toBeTruthy();
    expect(screen.getByText(/Approved Applicant/)).toBeTruthy();
  });

  it("applies a ?filter=pending deep link on the first view", async () => {
    const user = userEvent.setup();
    renderPage("/admin/candidates?filter=pending");
    await expandParties(user);

    expect(isActive(chip(/^pending$/i))).toBe(true);
    expect(screen.getByText(/Pending Applicant/)).toBeTruthy();
    expect(screen.queryByText(/Approved Applicant/)).toBeNull();
  });

  it("strips the param from the URL so the tab reopens on All", () => {
    renderPage("/admin/candidates?filter=pending");

    // the deep link is consumed, not left behind for the next visit
    expect(screen.getByTestId("location").textContent).toBe("/admin/candidates");
  });

  it("falls back to All for an unsupported filter param", async () => {
    const user = userEvent.setup();
    // "rejected" is no longer a chip on this surface
    renderPage("/admin/candidates?filter=rejected");
    await expandParties(user);

    expect(isActive(chip(/^all$/i))).toBe(true);
    expect(screen.getByText(/Approved Applicant/)).toBeTruthy();
  });

  it("re-applies a deep link arriving while the page is already mounted", async () => {
    const user = userEvent.setup();
    renderPage("/admin/candidates?filter=approved");
    await expandParties(user);

    expect(isActive(chip(/^approved$/i))).toBe(true);
    expect(screen.getByText(/Approved Applicant/)).toBeTruthy();
    expect(screen.queryByText(/Pending Applicant/)).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("/admin/candidates");
  });
});

describe("AdminCandidates review order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Chief, so the party-President gate never hides a row from these assertions.
    mockUseApp.mockReturnValue({
      currentUser: {
        id: "1",
        name: "Chief Commissioner",
        role: "admin",
        commissionerRole: "chief",
      },
      // Deliberately unordered: newest-submission-first is what the page used
      // to render, and it is exactly what these tests pin down a fix for.
      candidates: [
        rosterCandidate("i1", "Ivan", "Omega", "President"),
        rosterCandidate("u1", "Zed", "Zulu", "Grade 12 Representative", "Unity Alliance"),
        rosterCandidate("p1", "Pia", "Alpha", "President", "Progress Party"),
        rosterCandidate("u2", "Vic", "Beta", "Vice President", "Unity Alliance"),
        rosterCandidate("u3", "Uma", "Yankee", "President", "Unity Alliance"),
        rosterCandidate("u4", "Abe", "Zeta", "President", "Unity Alliance"),
      ],
      setCandidates: vi.fn(),
      electionPeriod: {},
      addLog: vi.fn(),
      insertNotification: vi.fn(),
      students: [],
    });
  });

  it("reads panels A→Z with Independent last", () => {
    renderPage();

    const panelNames = Array.from(
      document.querySelectorAll("button div.font-semibold"),
    ).map((el) => el.textContent);

    expect(panelNames).toEqual([
      "Progress Party",
      "Unity Alliance",
      "Independent",
    ]);
  });

  it("sorts each roster by ballot order, then surname", async () => {
    const user = userEvent.setup();
    renderPage();
    await expandAllPanels(user);

    expect(memberNames()).toEqual([
      // Progress Party — its single President
      "Pia Alpha",
      // Unity Alliance — President (by surname), then the lower offices
      "Uma Yankee",
      "Abe Zeta",
      "Vic Beta",
      "Zed Zulu",
      // Independent — last panel
      "Ivan Omega",
    ]);
  });
});

describe("AdminCandidates rejection dialog junk guard (SAME-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseApp.mockReturnValue({
      currentUser: {
        id: "1",
        name: "Screening Commissioner",
        role: "admin",
        commissionerRole: "screening_validation",
      },
      candidates: [candidate("pending", "1", "Pending Applicant")],
      setCandidates: vi.fn(),
      electionPeriod: {},
      addLog: vi.fn(),
      insertNotification: vi.fn(),
      students: [],
    });
  });

  async function openRejectDialog(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: /Independent/ }));
    await user.click(screen.getByRole("button", { name: /View Application Details/i }));
    await user.click(screen.getByRole("button", { name: /Reject/i }));
  }

  it("keeps the Reject button disabled while the remarks are only dots and spaces", async () => {
    const user = userEvent.setup();
    renderPage();
    await openRejectDialog(user);

    await user.click(screen.getByRole("checkbox", { name: "Incomplete Documents" }));
    const remarks = screen.getByPlaceholderText(/Explain the decision for the student/i);
    await user.type(remarks, ". . .");

    expect(screen.getByRole("button", { name: "Reject Candidate" })).toBeDisabled();

    // Real remarks enable the reject action.
    await user.clear(remarks);
    await user.type(remarks, "The submitted documents are incomplete.");
    expect(screen.getByRole("button", { name: "Reject Candidate" })).toBeEnabled();
  });

  it("ignores a dots-only Others reason until it carries real words", async () => {
    const user = userEvent.setup();
    renderPage();
    await openRejectDialog(user);

    // A junk-only "Others" text is not a reason: no tier is derived and the
    // Reject button stays disabled even with real remarks.
    await user.click(screen.getByRole("checkbox", { name: "Others" }));
    await user.type(screen.getByPlaceholderText(/Specify the reason/i), ".");
    await user.type(screen.getByPlaceholderText(/Explain the decision for the student/i), "Real remarks.");
    expect(screen.getByRole("button", { name: "Reject Candidate" })).toBeDisabled();

    await user.clear(screen.getByPlaceholderText(/Specify the reason/i));
    await user.type(screen.getByPlaceholderText(/Specify the reason/i), "Submitted a falsified medical certificate.");
    expect(screen.getByRole("button", { name: "Reject Candidate" })).toBeEnabled();
  });
});

describe("AdminCandidates review emailer", () => {
  // The verdict email resolves its recipient from the DATABASE (the edge
  // function re-reads the rows) — the page just hands over the candidate id
  // and reports the outcome via toast.  These tests pin that hand-off.
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
    mockUseApp.mockReturnValue({
      currentUser: {
        id: "1",
        name: "Screening Commissioner",
        role: "admin",
        commissionerRole: "screening_validation",
      },
      candidates: [candidate("pending", "1", "Email Applicant")],
      setCandidates: vi.fn(),
      electionPeriod: {},
      addLog: vi.fn(),
      insertNotification: vi.fn(),
      students: [
        {
          id: "student-1",
          firstName: "Test",
          lastName: "Email Applicant",
          gradeLevel: "Grade 12",
          gender: "Male",
          birthdate: "2010-05-01",
          lrn: "123456789012",
          status: "approved",
          email: "student1@cnnhs.edu",
          registeredAt: "2026-01-10",
        },
      ],
    });
  });

  async function openDetails(user: ReturnType<typeof userEvent.setup>) {
    renderPage();
    await expandParties(user);
    await user.click(screen.getByRole("button", { name: /View Application Details/i }));
  }

  it("sends the approval email after a successful approve", async () => {
    const user = userEvent.setup();
    await openDetails(user);
    // The exact accessible name — /Approve/i also matches the "approved"
    // status chip on the page behind the modal.
    await user.click(screen.getByRole("button", { name: "\u2713 Approve" }));

    await waitFor(() => expect(mockNotifyCandidacyReviewEmail).toHaveBeenCalledTimes(1));
    expect(mockNotifyCandidacyReviewEmail).toHaveBeenCalledWith("1");
    expect(mockReviewCandidacyRpc).toHaveBeenCalledWith("1", "approve", undefined, undefined, undefined, "1");
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });

  it("sends the rejection email after a successful reject", async () => {
    const user = userEvent.setup();
    await openDetails(user);
    await user.click(screen.getByRole("button", { name: /Reject/i }));

    await user.click(screen.getByRole("checkbox", { name: "Incomplete Documents" }));
    await user.type(
      screen.getByPlaceholderText(/Explain the decision for the student/i),
      "The submitted documents are incomplete.",
    );
    await user.click(screen.getByRole("button", { name: "Reject Candidate" }));

    await waitFor(() => expect(mockNotifyCandidacyReviewEmail).toHaveBeenCalledTimes(1));
    expect(mockNotifyCandidacyReviewEmail).toHaveBeenCalledWith("1");
    expect(mockReviewCandidacyRpc).toHaveBeenCalledWith(
      "1",
      "reject",
      "Incomplete Documents",
      "The submitted documents are incomplete.",
      "low",
      "1",
    );
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });

  it("keeps the approval when the email send fails", async () => {
    mockNotifyCandidacyReviewEmail.mockRejectedValueOnce(new Error("send failed"));
    const user = userEvent.setup();
    await openDetails(user);
    await user.click(screen.getByRole("button", { name: "\u2713 Approve" }));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("The candidate was approved, but the notification email failed to send."),
    );
    // The review RPC still ran — a failed email never blocks the verdict —
    // and the success toast is suppressed in favour of the failure one.
    expect(mockReviewCandidacyRpc).toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });
});

describe("AdminCandidates withdrawn candidacy record (144)", () => {
  // A student's own withdrawal: the row carries the reason Title +
  // Description plus when and at which stage it happened.
  const withdrawnCandidate = {
    ...candidate("withdrawn", "3", "Withdrawn Applicant"),
    withdrawalReason: "Personal reasons",
    withdrawalDetails: "A family matter came up.",
    withdrawnAt: "2026-11-20T10:00:00+00:00",
    withdrawnStage: "campaign",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseApp.mockReturnValue({
      currentUser: {
        id: "1",
        name: "Screening Commissioner",
        role: "admin",
        commissionerRole: "screening_validation",
      },
      candidates: [withdrawnCandidate, candidate("pending", "1", "Pending Applicant")],
      setCandidates: vi.fn(),
      electionPeriod: {},
      addLog: vi.fn(),
      insertNotification: vi.fn(),
      students: [],
    });
  });

  it("lists withdrawn candidates under the withdrawn chip, honoring the deep link", async () => {
    const user = userEvent.setup();
    // 144's RPC notification deep-links to ?filter=withdrawn.
    renderPage("/admin/candidates?filter=withdrawn");
    await expandParties(user);

    expect(isActive(chip(/^withdrawn$/i))).toBe(true);
    expect(screen.getByText(/Withdrawn Applicant/)).toBeTruthy();
    expect(screen.queryByText(/Pending Applicant/)).toBeNull();
    // The reason Title rides the roster row itself.
    expect(screen.getAllByText("Personal reasons").length).toBeGreaterThan(0);
  });

  it("shows the FULL reason (Title + Description) in the details modal with no review actions", async () => {
    const user = userEvent.setup();
    renderPage("/admin/candidates?filter=withdrawn");
    await expandParties(user);
    await user.click(screen.getByText("View Application Details"));

    expect(await screen.findByText("Withdrawal Reason")).toBeTruthy();
    // The title appears twice on this filtered view (roster row + modal).
    expect(screen.getAllByText("Personal reasons").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("A family matter came up.")).toBeTruthy();
    expect(screen.getByText(/During the campaign stage/i)).toBeTruthy();
    // A withdrawal is the student's own decision — the Screening Office
    // cannot approve or reject it any more.
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reject/ })).toBeNull();
  });
});
