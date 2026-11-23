// notify_candidacy_review/index.ts
// =============================================================
// Candidacy application review emails — approved / rejected.
//
// Called by the Chief / Screening Commissioner's Candidates page
// immediately after a successful review_candidacy_rpc call
// (POST { candidateId }).  The function re-reads everything from the
// database with the service role — the caller never supplies the
// verdict, the recipient address, or the message body, so a tampered
// request can only ever (re)send the truthful email for a review that
// already happened:
//   * candidates row, status = 'approved'
//                -> congratulations email for the contested office
//   * candidates row, status = 'rejected'
//                -> rejection email quoting the recorded reason items
//                   and remarks, with tier-specific next steps (low =
//                   revise & resubmit this period, high = disqualified)
//   * still pending / ongoingSubmission
//                -> 200 { ok: true, skipped: true }, no email
//
// Unlike registration rejections (134 — the students row is deleted, so
// a notice-queue table carries the reason), a rejected CANDIDATES row
// persists with its rejection_* columns — the live row is the only
// source of truth, so no queue table is needed here.
//
// Transport is the Brevo HTTP API — the house emailer since
// send_password_reset (hosted Deno Deploy blocks outbound SMTP ports
// 25/465/587).  Secrets live in Supabase function secrets, never in code:
//   supabase secrets set BREVO_API_KEY=... BREVO_SENDER_EMAIL=...
// (BREVO_SENDER_NAME optional, defaults to "CNNHS-SVoCK".)
//
// Identity mirrors review_candidacy_rpc: the x-session-token side
// channel resolves the 022 session spine, and the requester must be an
// adminprofiles member (chief / commissioner / co_commissioner) — the
// exact gate the review RPC itself enforces.  verify_jwt = false
// (config.toml) because identity comes from the side channel, not a
// platform JWT.
// =============================================================

/// <reference lib="deno.window" />
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// x-session-token stays in the allow-list (house CORS block) — the browser
// preflight must accept the side-channel header.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-session-token",
};

const json = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return bytesToHex(new Uint8Array(digest));
}

function escapeHtml(value: string): string {
  // "\x26" is the hex escape for the ampersand character, so each entity
  // string below is built from it and can never be decoded away when the
  // file is transported or transformed.
  return value
    .replace(/&/g, "\x26amp;")
    .replace(/</g, "\x26lt;")
    .replace(/>/g, "\x26gt;")
    .replace(/"/g, "\x26quot;")
    .replace(/'/g, "\x26#39;");
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Deployed student pages — linked from the verdict emails.
const STUDENT_DASHBOARD_URL = "https://cnnhs-svock.netlify.app/student/dashboard";
const STUDENT_APPLY_URL = "https://cnnhs-svock.netlify.app/student/apply";

// The review dialog joins the selected reasons with "; " (112), so both
// newlines and semicolons separate items in the stored reason.  Email
// renders each non-empty fragment as a list item; the fallback covers
// rejects stored before the rejection dialog kept any reason.
function reasonItems(reason: string | null): string[] {
  const items = (reason ?? "")
    .split(/\n|;/)
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter((line) => line.length > 0);
  if (items.length > 0) return items;
  return [
    "Your submitted candidacy application did not pass the Commission's screening.",
    "Please get in touch with the Commission so they can explain the decision and the steps you can still take.",
  ];
}

interface CandidateRow {
  id: string;
  status: string;
  surname: string;
  given_name: string;
  middle_name: string | null;
  extension_name: string | null;
  grade_level: string;
  position: string;
  email: string;
  rejection_reason: string | null;
  rejection_details: string | null;
  rejection_tier: "low" | "high" | null;
  students: {
    first_name: string;
    middle_name: string | null;
    last_name: string;
    email: string;
    lrn: string;
  } | null;
  parties: { name: string | null } | null;
  election_periods: { school_year: string | null } | null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed" });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // 1. Identity: x-session-token side channel ONLY.
    const token = req.headers.get("x-session-token");
    if (!token || token.length === 0) return json(401, { error: "missing session token" });

    // 2. Service-role client for every read and mutation (identity is
    //    resolved from the sessions table, not a platform JWT).
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 3. Resolve the session by sha256 token_hash (022 derivation).
    const tokenHash = await sha256Hex(token);
    const { data: session, error: sessionError } = await adminClient
      .from("sessions")
      .select("user_id, expires_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (sessionError) throw new Error(sessionError.message);

    // Expired row -> mirror the 022 lazy-delete contract: treat as absent,
    // delete it, reject.
    if (session && session.expires_at && new Date(session.expires_at) < new Date()) {
      await adminClient.from("sessions").delete().eq("token_hash", tokenHash);
      return json(401, { error: "missing session token" });
    }
    if (!session) return json(401, { error: "missing session token" });

    // 4. Requester must be an adminprofiles member — the same gate the
    //    review_candidacy_rpc RPC enforces (chief / commissioner /
    //    co_commissioner).
    const { data: actor } = await adminClient
      .from("adminprofiles")
      .select("full_name, role_type")
      .eq("id", session.user_id)
      .maybeSingle();

    if (!actor || !["chief", "commissioner", "co_commissioner"].includes(actor.role_type)) {
      return json(403, { error: "Only members of the Commission can send candidacy review emails." });
    }

    // 5. Body validation — nothing but the row id travels from the client.
    const body = await req.json().catch(() => ({}));
    const candidateId = typeof (body as { candidateId?: unknown }).candidateId === "string"
      ? (body as { candidateId: string }).candidateId.trim()
      : "";
    if (!candidateId || !UUID_PATTERN.test(candidateId)) {
      return json(400, { error: "A valid candidateId is required." });
    }

    // 6. Resolve WHAT to send from the live candidates row (one embedded
    //    read: the account student, the party, and the election period).
    //    The students embed MUST be pinned with the FK hint: since 054 the
    //    table carries a SECOND foreign key to students (party_decided_by —
    //    the party president who decided the application), and a bare
    //    "students(...)" is ambiguous for PostgREST (PGRST201) — the read
    //    errors and the request dies as an opaque 500 before the 404 check.
    const { data: candidate, error: candidateError } = await adminClient
      .from("candidates")
      .select(
        "id, status, surname, given_name, middle_name, extension_name, grade_level, position, email, " +
          "rejection_reason, rejection_details, rejection_tier, " +
          "students!candidates_student_id_fkey(first_name, middle_name, last_name, email, lrn), " +
          "parties(name), election_periods(school_year)",
      )
      .eq("id", candidateId)
      .maybeSingle();

    if (candidateError) throw new Error(candidateError.message);
    if (!candidate) return json(404, { error: "Candidacy application not found." });

    const row = candidate as unknown as CandidateRow;

    // Not reviewed yet (or back in submission) — nothing to announce.
    if (row.status !== "approved" && row.status !== "rejected") {
      return json(200, { ok: true, skipped: true });
    }

    // Recipient: the student's ACCOUNT email first (the address tied to
    // their SVoCK login, same one the registration emailer uses); the
    // contact email typed on the application form is the fallback.
    const recipientEmail = row.students?.email || row.email || "";
    if (!recipientEmail) {
      return json(400, { error: "The candidacy application has no email address on file." });
    }

    // Greeting name: the account student's registered name, falling back
    // to the name typed on the application itself.
    const fullName =
      [row.students?.first_name, row.students?.middle_name, row.students?.last_name]
        .filter(Boolean)
        .join(" ") ||
      [row.given_name, row.middle_name, row.surname, row.extension_name]
        .filter(Boolean)
        .join(" ");
    const lrn = row.students?.lrn || "—";
    const partyName = row.parties?.name || "Independent";
    const schoolYear = row.election_periods?.school_year || "the current school year";

    const safeName = escapeHtml(fullName || "Student");
    const safeLrn = escapeHtml(lrn);
    const safePosition = escapeHtml(row.position);
    const safeParty = escapeHtml(partyName);
    const safeYear = escapeHtml(schoolYear);

    // 7. Compose the email for the resolved verdict (Tagalog house copy,
    //    mirroring notify_student_review / send_password_reset).
    let subject: string;
    let htmlContent: string;
    let textContent: string;

    if (row.status === "approved") {
      subject = "SVoCK — Candidacy Application Approved";
      htmlContent = `
        <p>Magandang araw, <strong>${safeName}</strong>,</p>
        <p>Maligayang pagbati! Ang iyong candidacy application para sa posisyong <strong>${safePosition}</strong> (${safeParty}) para sa school year <strong>${safeYear}</strong> ay <strong style="color:#15803d;">APPROVED</strong> na ng Electoral Commission.</p>
        <p>Opisyal ka nang kandidato sa darating na halalan. Abangan ang mga susunod na anunsyo tungkol sa campaign period at mga patakaran ng halalan sa iyong SVoCK account.</p>
        <p style="margin:24px 0;">
          <a href="${STUDENT_DASHBOARD_URL}" style="display:inline-block; background-color:#15803d; color:#ffffff; padding:12px 28px; border-radius:6px; text-decoration:none; font-weight:bold;">Buksan ang SVoCK Dashboard</a>
        </p>
        <p style="font-size:13px; color:#555;">O pindutin ang link: <a href="${STUDENT_DASHBOARD_URL}" style="color:#15803d;">${STUDENT_DASHBOARD_URL}</a></p>
        <p style="font-size:13px; color:#555;">LRN: <strong>${safeLrn}</strong></p>
        <p>Kung may katanungan ka, makipag-ugnayan sa Electoral Commission.</p>
        <p>Maraming salamat at nawa'y maging makabuluhan ang iyong paglilingkod.</p>
        <p><strong>CNNHS-SVoCK Electoral Commission</strong></p>
      `;
      textContent =
        `Magandang araw, ${fullName || "Student"},\n\n` +
        `Maligayang pagbati! Ang iyong candidacy application para sa posisyong ${row.position} (${partyName}) para sa school year ${schoolYear} ay APPROVED na ng Electoral Commission.\n` +
        `Opisyal ka nang kandidato sa darating na halalan. Abangan ang mga susunod na anunsyo sa iyong SVoCK account.\n` +
        `Dashboard: ${STUDENT_DASHBOARD_URL}\n` +
        `LRN: ${lrn}\n\n` +
        `CNNHS-SVoCK Electoral Commission`;
    } else {
      const items = reasonItems(row.rejection_reason);
      const listHtml = items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
      const listText = items.map((item) => `  - ${item}`).join("\n");
      const details = (row.rejection_details ?? "").trim();

      // Tier-specific next steps: low = fixable (revise & resubmit within
      // the period), high = disqualifying for this election period.
      const nextStepHtml = row.rejection_tier === "high"
        ? `<p>Ang rejection na ito ay <strong style="color:#b91c1c;">disqualifying</strong> — hindi na muling maisusumite ang iyong candidacy application para sa school year na <strong>${safeYear}</strong>.</p>`
        : `<p>Maaari mong ayusin ang mga nabanggit at <strong>muling magsumite</strong> ng candidacy application sa loob ng kasalukuyang election period.</p>
        <p style="margin:24px 0;">
          <a href="${STUDENT_APPLY_URL}" style="display:inline-block; background-color:#15803d; color:#ffffff; padding:12px 28px; border-radius:6px; text-decoration:none; font-weight:bold;">Muling Mag-apply sa SVoCK</a>
        </p>
        <p style="font-size:13px; color:#555;">O pindutin ang link: <a href="${STUDENT_APPLY_URL}" style="color:#15803d;">${STUDENT_APPLY_URL}</a></p>`;
      const nextStepText = row.rejection_tier === "high"
        ? `Ang rejection na ito ay DISQUALIFYING — hindi na muling maisusumite ang iyong candidacy application para sa school year na ${schoolYear}.`
        : `Maaari mong ayusin ang mga nabanggit at muling magsumite ng candidacy application sa loob ng kasalukuyang election period.\nApply dito: ${STUDENT_APPLY_URL}`;

      htmlContent = `
        <p>Magandang araw, <strong>${safeName}</strong>,</p>
        <p>Paumanhin, ang iyong candidacy application para sa posisyong <strong>${safePosition}</strong> (${safeParty}) para sa school year <strong>${safeYear}</strong> ay <strong style="color:#b91c1c;">hindi naaprubahan (rejected)</strong> ng Electoral Commission.</p>
        <p>Narito ang mga dahilan ng desisyon:</p>
        <ul>${listHtml}</ul>
        ${details ? `<p><strong>Karagdagang paliwanag mula sa Commission:</strong></p><p>${escapeHtml(details)}</p>` : ""}
        ${nextStepHtml}
        <p style="font-size:13px; color:#555;">LRN: <strong>${safeLrn}</strong></p>
        <p>Kung may katanungan ka tungkol sa desisyon, makipag-ugnayan sa Electoral Commission.</p>
        <p>Maraming salamat.</p>
        <p><strong>CNNHS-SVoCK Electoral Commission</strong></p>
      `;
      textContent =
        `Magandang araw, ${fullName || "Student"},\n\n` +
        `Paumanhin, ang iyong candidacy application para sa posisyong ${row.position} (${partyName}) para sa school year ${schoolYear} ay hindi naaprubahan (rejected) ng Electoral Commission.\n\n` +
        `Mga dahilan ng desisyon:\n${listText}\n\n` +
        (details ? `Karagdagang paliwanag mula sa Commission:\n${details}\n\n` : "") +
        `${nextStepText}\n` +
        `LRN: ${lrn}\n\n` +
        `Kung may katanungan ka tungkol sa desisyon, makipag-ugnayan sa Electoral Commission.\n\n` +
        `CNNHS-SVoCK Electoral Commission`;
    }

    // 8. Deliver through Brevo (HTTP API — see header note).
    const brevoKey = Deno.env.get("BREVO_API_KEY");
    const senderEmail = Deno.env.get("BREVO_SENDER_EMAIL");
    const senderName = Deno.env.get("BREVO_SENDER_NAME") ?? "CNNHS-SVoCK";

    if (!brevoKey || !senderEmail) {
      console.error("notify_candidacy_review: BREVO_API_KEY / BREVO_SENDER_EMAIL secrets are not set");
      return json(500, { error: "The email service is not configured. Please contact the administrator." });
    }

    const brevoRes = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoKey,
        "accept": "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: recipientEmail, name: fullName || undefined }],
        subject,
        htmlContent,
        textContent,
      }),
    });

    if (!brevoRes.ok) {
      const detail = await brevoRes.text().catch(() => "");
      console.error(`notify_candidacy_review: Brevo ${brevoRes.status}: ${detail}`);
      return json(502, { error: "Unable to send the notification email right now. Please try again later." });
    }

    // 9. Audit (best-effort — never fail the request over it).
    try {
      await adminClient.from("audit_logs").insert({
        actor_id: session.user_id,
        actor_name: actor.full_name || "Administrator",
        actor_role: "admin",
        action: "Candidacy Review Email Sent",
        details: `${row.status === "approved" ? "Approval" : "Rejection"} email sent to ${recipientEmail} for ${fullName || row.given_name + " " + row.surname} (${row.position})`,
        type: "info",
      });
    } catch (err) {
      console.error("notify_candidacy_review: audit log failed", err);
    }

    return json(200, { ok: true });
  } catch (err) {
    console.error("notify_candidacy_review error:", err);
    return json(500, { error: "Unexpected server error. Please try again later." });
  }
});
