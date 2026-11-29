import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  ProclamationDialog,
  type DisqualifiedCandidateRow,
  type WithdrawnCandidateRow,
} from "./ProclamationDialog";
import type { ProclamationTallyRow } from "../lib/supabaseData";

/**
 * 144 — the withdrawn candidates in the Publish & Proclaim review:
 * read-only rows BELOW the disqualified block of their position, each with
 * its reason Title (clickable to reveal the Description), and the orphan
 * section for a position emptied entirely by withdrawals.  The dialog is a
 * pure component — no Supabase, no router — so it renders directly.
 */

const tally: ProclamationTallyRow[] = [
  { position: "President", candidateId: "a1", candidateName: "Alice Able", partyName: null, votes: 10 },
  { position: "President", candidateId: "b2", candidateName: "Ben Bravo", partyName: "Unity", votes: 4 },
];

const disqualified: DisqualifiedCandidateRow[] = [
  {
    candidateId: "d9",
    candidateName: "Dan Disqualified",
    partyName: null,
    position: "President",
    subject: "Impersonation",
    findings: "The board found the complaint true.",
    sanctions: ["Disqualification"],
    grievanceId: "g1",
  },
];

const withdrawn: WithdrawnCandidateRow[] = [
  {
    candidateId: "w7",
    candidateName: "Wanda Withdrew",
    partyName: "Unity",
    position: "President",
    reasonTitle: "Personal reasons",
    reasonDetails: "A family matter came up.",
  },
];

function renderDialog(overrides: Partial<Parameters<typeof ProclamationDialog>[0]> = {}) {
  return render(
    <ProclamationDialog
      open
      loading={false}
      confirming={false}
      error={null}
      tally={tally}
      complaintSubjects={[]}
      hasComplaints={false}
      substantiatedGrievances={[]}
      otherResolved={[]}
      withdrawnCandidates={withdrawn}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
      {...overrides}
    />,
  );
}

describe("ProclamationDialog — withdrawn candidates (144)", () => {
  it("lists the withdrawn candidate below the disqualified block, unpickable", () => {
    renderDialog({ disqualifiedCandidates: disqualified });

    // The withdrawn block carries its own header, distinct from the
    // disqualified one.
    expect(screen.getByText(/Withdrawn — excluded from the tally/i)).toBeTruthy();
    expect(screen.getByText(/Disqualified — excluded from the tally/i)).toBeTruthy();
    expect(screen.getByText("Wanda Withdrew")).toBeTruthy();

    // Never a button: a withdrawn candidate cannot be picked as a winner.
    // (The reason toggle below the row IS a button — but the candidate row
    // itself, the div the name lives in, is not clickable.)
    expect(screen.getByText("Wanda Withdrew").closest("button")).toBeNull();

    // The running candidates above still render their normal (pickable when
    // relevant) rows — untouched by the withdrawn block.
    expect(screen.getByText("Alice Able")).toBeTruthy();
  });

  it("reveals the reason Description only when the Title is clicked", async () => {
    const user = userEvent.setup();
    renderDialog();

    // The Title is listed; the Description is hidden until revealed.
    expect(screen.getByText(/Reason: Personal reasons/)).toBeTruthy();
    expect(screen.queryByText("A family matter came up.")).toBeNull();

    await user.click(screen.getByText(/Reason: Personal reasons/));
    expect(screen.getByText("A family matter came up.")).toBeTruthy();

    await user.click(screen.getByText(/Reason: Personal reasons/));
    expect(screen.queryByText("A family matter came up.")).toBeNull();
  });

  it("renders a plain Title when no Description was recorded", () => {
    renderDialog({
      withdrawnCandidates: [{ ...withdrawn[0], reasonDetails: null }],
    });

    // The Title is listed as plain text (no toggle to reveal anything).
    expect(screen.getByText("Personal reasons")).toBeTruthy();
    // Nothing to reveal: no disclosure exists for it.
    expect(screen.queryByText("Description")).toBeNull();
  });

  it("gives a position emptied by withdrawals its own orphan section", () => {
    renderDialog({ tally: [], disqualifiedCandidates: [] });

    // No tally rows at all — the review still shows why nothing can be
    // proclaimed for that position.
    expect(screen.getByText("All candidates withdrawn")).toBeTruthy();
    expect(screen.getByText("Wanda Withdrew")).toBeTruthy();
  });

  it("shows nothing withdrawn when no candidate withdrew", () => {
    renderDialog({ withdrawnCandidates: [] });

    expect(screen.queryByText(/Withdrawn — excluded from the tally/i)).toBeNull();
    expect(screen.queryByText("All candidates withdrawn")).toBeNull();
  });
});
