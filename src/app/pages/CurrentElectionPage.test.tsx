import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CurrentElectionPage, {
  buildPartyColorTheme,
  buildPartyThemes,
  getPartyTheme,
  groupCandidatesByParty,
} from "./CurrentElectionPage";
import type { PublicCurrentCandidate, PublicCurrentElection } from "../lib/supabaseData";

const { mockGetCurrentPublicElection } = vi.hoisted(() => ({
  mockGetCurrentPublicElection: vi.fn(),
}));

vi.mock("../lib/supabaseData", () => ({
  getCurrentPublicElection: mockGetCurrentPublicElection,
}));

function candidate(overrides: Partial<PublicCurrentCandidate> = {}): PublicCurrentCandidate {
  return {
    id: "candidate-1",
    name: "Candidate One",
    position: "President",
    gradeLevel: "12",
    partyAffiliation: "Alpha",
    ...overrides,
  };
}

function election(overrides: Partial<PublicCurrentElection> = {}): PublicCurrentElection {
  return {
    id: "election-1",
    stage: "voting",
    electionDate: "2026-09-25",
    startTime: "08:00",
    endDate: "2026-09-25",
    endTime: "18:00",
    venue: "CNNHS Gym",
    votingMethod: "plurality",
    candidates: [],
    ...overrides,
  };
}

function renderPage() {
  render(
    <MemoryRouter>
      <CurrentElectionPage />
    </MemoryRouter>,
  );
}

describe("CurrentElectionPage", () => {
  beforeEach(() => {
    mockGetCurrentPublicElection.mockReset();
  });

  it("shows no current election when no active election exists", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(null);

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "No Current Election" })).toBeTruthy();
    });
  });

  it("groups active approved candidates by party", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(
      election({
        candidates: [
          candidate(),
          candidate({ id: "candidate-2", name: "Candidate Two", partyAffiliation: "Beta" }),
          candidate({ id: "candidate-3", name: "Candidate Three", partyAffiliation: undefined }),
        ],
      }),
    );

    renderPage();

    await waitFor(() => {
      // Each party name renders twice — the tab (h2) and the slate banner
      // (h3) — so assert presence rather than uniqueness.
      expect(screen.getAllByRole("heading", { name: "Alpha" }).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("heading", { name: "Beta" }).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("heading", { name: "Independent" }).length).toBeGreaterThan(0);
    });

    expect(screen.getByText("Candidate One")).toBeTruthy();
    expect(screen.getByText("Candidate Two")).toBeTruthy();
    expect(screen.getByText("Candidate Three")).toBeTruthy();
    expect(screen.queryByText(/votes/i)).toBeNull();
  });

  it("shows an active election with no approved candidates", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(election());

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "No Approved Candidates Yet" })).toBeTruthy();
    });
  });

  it("publicizes the approved slate during the campaign stage", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(
      election({ stage: "campaign", candidates: [candidate()] }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Campaign period")).toBeTruthy();
      expect(screen.getByText("Candidate One")).toBeTruthy();
    });
  });

  it("keeps the voting badge while voting is in progress", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(election());

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Voting in progress")).toBeTruthy();
    });
  });

  it.each([
    ["fingerprint_registration", "Fingerprint Registration"],
    ["results", "Voting concluded"],
  ] as const)("shows the %s stage badge", async (stage, label) => {
    mockGetCurrentPublicElection.mockResolvedValue(election({ stage }));

    renderPage();

    await waitFor(() => {
      expect(screen.getByText(label)).toBeTruthy();
    });
  });

  it("announces the underway election during the Application of Candidacy stage", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(
      election({ stage: "application", candidates: [candidate()] }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("The election is underway")).toBeTruthy();
      expect(screen.getByText("Current stage: Application of Candidacy")).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Application of Candidacy" })).toBeTruthy();
    });

    // Stage 1 publicizes the period only — the slate stays hidden.
    expect(screen.queryByText("Candidate One")).toBeNull();
    expect(screen.queryByRole("heading", { name: "No Current Election" })).toBeNull();
  });

  it("shows an error state when the election query fails", async () => {
    mockGetCurrentPublicElection.mockRejectedValue(new Error("network error"));

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Unable to Load Current Election" })).toBeTruthy();
    });
  });
});

describe("groupCandidatesByParty", () => {
  it("groups independents separately and sorts positions within each party", () => {
    const groups = groupCandidatesByParty([
      candidate({ id: "secretary", name: "Alpha Secretary", position: "Secretary" }),
      candidate({ id: "president", name: "Alpha President", position: "President" }),
      candidate({ id: "independent", name: "Independent Candidate", partyAffiliation: undefined }),
    ]);

    expect(groups.map((group) => group.name)).toEqual(["Alpha", "Independent"]);
    expect(groups[0].candidates.map((entry) => entry.position)).toEqual(["President", "Secretary"]);
  });

  it("carries the party's chosen ballot color into the group (141)", () => {
    const groups = groupCandidatesByParty([
      candidate({ id: "c1", partyColor: "#1D4ED8" }),
      candidate({ id: "c2", name: "Candidate Two", partyColor: "#1D4ED8" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].color).toBe("#1D4ED8");
  });

  it("leaves the group color undefined for a party without a chosen one", () => {
    const groups = groupCandidatesByParty([candidate()]);

    expect(groups[0].color).toBeUndefined();
  });
});

describe("party ballot colors (141)", () => {
  it("derives the full theme from the President's chosen color", () => {
    const theme = buildPartyColorTheme("#1D4ED8");

    expect(theme).not.toBeNull();
    expect(theme!.primary).toBe("#1D4ED8");
    // The hover shade darkens toward black, the card washes toward white.
    expect(theme!.primaryHover).toMatch(/^#[0-9a-f]{6}$/);
    expect(parseInt(theme!.primaryHover.slice(1, 3), 16)).toBeLessThan(0x1d);
    expect(theme!.gradient).toContain("linear-gradient(135deg");
    expect(theme!.cardBg).toContain("linear-gradient(180deg, #FFFFFF");
    // The rgba washes carry the chosen color's channels at the palette alphas.
    expect(theme!.badgeBg).toBe("rgba(29, 78, 216, 0.08)");
    expect(theme!.badgeBorder).toBe("rgba(29, 78, 216, 0.2)");
    expect(theme!.shadowColor).toBe("rgba(29, 78, 216, 0.22)");
  });

  it("accepts lowercase hex and normalizes the primary", () => {
    const theme = buildPartyColorTheme("#1d4ed8");

    expect(theme!.primary).toBe("#1D4ED8");
  });

  it.each(["red", "#12345", "#1234567", "1D4ED8", ""])(
    "refuses the malformed color %j",
    (malformed) => {
      expect(buildPartyColorTheme(malformed)).toBeNull();
    },
  );

  it("lets a chosen color override the automatic palette entry", () => {
    // Index 0 of the fixed palette is the school maroon — a party that chose
    // blue must not inherit it.
    expect(getPartyTheme("Alpha", 0).primary).toBe("#5C0102");
    expect(getPartyTheme("Alpha", 0, "#1D4ED8").primary).toBe("#1D4ED8");
  });

  it("falls back to the palette for a malformed stored color", () => {
    // The DB check constraint should make this unreachable; the fallback is
    // the safety net if a hand-edited row slips past it.
    expect(getPartyTheme("Alpha", 1, "not-a-color").primary).toBe("#1D4ED8"); // palette index 1
  });

  it("keeps the Independent slate gray regardless of any color", () => {
    expect(getPartyTheme("Independent", 0, "#1D4ED8").primary).toBe("#475569");
  });

  it("wears the President's chosen color on the party slate", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(
      election({ candidates: [candidate({ partyColor: "#1D4ED8" })] }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Candidate One")).toBeTruthy();
    });

    // The "Party Slate" label renders theme.primary as its inline color;
    // jsdom reports it in rgb form.
    const slateLabel = screen.getAllByText("Party Slate")[0];
    expect(slateLabel.style.color).toBe("rgb(29, 78, 216)");
  });

  it("keeps the automatic palette color on a party without a chosen one", async () => {
    mockGetCurrentPublicElection.mockResolvedValue(election({ candidates: [candidate()] }));

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Candidate One")).toBeTruthy();
    });

    // Palette index 0 is the school maroon #5C0102.
    const slateLabel = screen.getAllByText("Party Slate")[0];
    expect(slateLabel.style.color).toBe("rgb(92, 1, 2)");
  });

  describe("automatic palette de-duplication (141b)", () => {
    const group = (name: string, color?: string) => ({
      name,
      ...(color ? { color } : {}),
      candidates: [],
    });

    it("keeps the plain index-based palette when nothing is claimed", () => {
      const themes = buildPartyThemes([group("Alpha"), group("Beta")]);
      expect(themes.get("alpha")?.primary).toBe("#5C0102"); // index 0
      expect(themes.get("beta")?.primary).toBe("#1D4ED8"); // index 1
    });

    it("skips a palette entry an explicit pick already wears", () => {
      // Beta is automatic at index 0; Alpha at index 1 explicitly picked the
      // maroon Beta would inherit — Beta advances to the next free entry.
      const themes = buildPartyThemes([group("Beta"), group("Alpha", "#5C0102")]);
      expect(themes.get("alpha")?.primary).toBe("#5C0102");
      expect(themes.get("beta")?.primary).toBe("#1D4ED8"); // palette index 1
    });

    it("an automatic party never duplicates another automatic party", () => {
      // Alpha explicitly wears palette index 1; Beta shifts to index 2 and
      // claims it, so Gamma (index 2) must move on to index 3.
      const themes = buildPartyThemes([
        group("Alpha", "#1D4ED8"),
        group("Beta"),
        group("Gamma"),
      ]);
      expect(themes.get("alpha")?.primary).toBe("#1D4ED8");
      expect(themes.get("beta")?.primary).toBe("#047857"); // palette index 2
      expect(themes.get("gamma")?.primary).toBe("#6D28D9"); // palette index 3
    });

    it("falls back to the index entry once every palette color is claimed", () => {
      const themes = buildPartyThemes([
        group("Solo"), // automatic at index 0
        group("P1", "#5C0102"),
        group("P2", "#1D4ED8"),
        group("P3", "#047857"),
        group("P4", "#6D28D9"),
        group("P5", "#D97706"),
      ]);
      expect(themes.get("solo")?.primary).toBe("#5C0102"); // a shared color beats none
    });

    it("treats a malformed stored color as automatic", () => {
      const themes = buildPartyThemes([group("Alpha", "not-a-color"), group("Beta")]);
      expect(themes.get("alpha")?.primary).toBe("#5C0102"); // index 0
      expect(themes.get("beta")?.primary).toBe("#1D4ED8"); // index 1
    });

    it("keeps the Independent slate gray and out of the palette race", () => {
      const themes = buildPartyThemes([group("Independent"), group("Alpha")]);
      expect(themes.get("independent")?.primary).toBe("#475569");
      expect(themes.get("alpha")?.primary).toBe("#1D4ED8"); // index 1
    });
  });
});
