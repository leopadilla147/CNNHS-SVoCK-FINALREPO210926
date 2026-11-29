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

// =============================================================
// Branded email shell + shared blocks — the design language of every
// SVoCK email (duplicated per function like the helpers above so each
// function stays standalone-deployable): full HTML document, table
// layout, inline styles — survives Gmail / Outlook / mobile.  600px
// white card on a soft neutral page, deep-maroon gradient header
// (#5C0102 -> #8B0103 -> #3D0001, the site's navbar brand) with the
// CN monogram + wordmark, a certificate-gold rule (#b45309), and the
// dark site footer (#111827).  The <style> block only adds small-
// screen progressive enhancement — every critical style is inline.
// =============================================================
const EMAIL_FONT = "'Montserrat', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

// Base body paragraph (margins overridden inline where needed).
const P_STYLE = `margin:0 0 14px; font-family:${EMAIL_FONT}; font-size:15px; line-height:1.65; color:#3f3f46;`;

function buildEmailHtml(title: string, bodyHtml: string): string {
  const year = new Date().getFullYear();
  return `<!DOCTYPE html>
<html lang="tl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<style>
  @media only screen and (max-width: 620px) {
    .svock-card { width: 100% !important; }
    .svock-gutter { padding: 18px 8px !important; }
    .svock-hdr { padding: 24px 22px !important; }
    .svock-pad { padding: 28px 22px 24px !important; }
    .svock-code { font-size: 24px !important; letter-spacing: 5px !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background-color:#f2f0f1;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#f2f0f1;">
    <tr>
      <td align="center" class="svock-gutter" style="padding:32px 12px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" class="svock-card" width="600" style="width:600px; max-width:600px; background-color:#ffffff; border:1px solid #e6e0e1; border-radius:12px;">
          <tr>
            <td class="svock-hdr" style="background-color:#5C0102; background-image:linear-gradient(135deg, #7A0203 0%, #5C0102 55%, #3D0001 100%); border-radius:12px 12px 0 0; padding:26px 36px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="width:56px; height:56px; border:3px solid #d97706; border-radius:50%; text-align:center; vertical-align:middle; padding:0;">
                    <img src="https://cnnhs-svock.netlify.app/cnnhs-logo.png" width="56" height="56" alt="CNNHS Seal" style="display:block; width:56px; height:56px; border-radius:50%; color:#f0dedd; font-family:${EMAIL_FONT}; font-size:11px; letter-spacing:0.5px;">
                  </td>
                  <td style="padding-left:16px; font-family:${EMAIL_FONT};">
                    <div style="font-size:19px; font-weight:bold; letter-spacing:0.5px; color:#ffffff; line-height:1.3;">CNNHS SVoCK</div>
                    <div style="font-size:12px; color:#f0dedd; letter-spacing:0.4px; line-height:1.5;">Camarines Norte National High School</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="height:4px; background-color:#b45309; background-image:linear-gradient(90deg, #d97706 0%, #b45309 100%); font-size:0; line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td class="svock-pad" style="padding:34px 40px 32px; background-color:#ffffff; font-family:${EMAIL_FONT};">
${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:#111827; border-radius:0 0 12px 12px; padding:24px 36px; text-align:center; font-family:${EMAIL_FONT};">
              <div style="font-size:13px; font-weight:bold; letter-spacing:0.6px; color:#ffffff;">CNNHS-SVoCK Electoral Commission</div>
              <div style="font-size:11px; color:#9ca3af; margin-top:4px;">Camarines Norte National High School</div>
              <div style="width:44px; height:2px; background-color:#b45309; margin:14px auto; font-size:0; line-height:0;">&nbsp;</div>
              <div style="font-size:11px; color:#6b7280; line-height:1.8;">
                Student Vote Counting Kiosk<br>
                <a href="https://cnnhs-svock.netlify.app" style="color:#9ca3af; text-decoration:none;">cnnhs-svock.netlify.app</a>
                &nbsp;&bull;&nbsp;
                <a href="mailto:cnnhsonline@gmail.com" style="color:#9ca3af; text-decoration:none;">cnnhsonline@gmail.com</a><br>
                &copy; ${year} Camarines Norte National High School &mdash; Election Management System
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// Verdict pill stamped at the top of review emails.
function pillHtml(text: string, bg: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">
      <tr>
        <td style="background-color:${bg}; border-radius:999px; padding:7px 20px; font-family:${EMAIL_FONT}; font-size:11px; font-weight:bold; letter-spacing:2.5px; color:#ffffff;">${text}</td>
      </tr>
    </table>`;
}

// Bulletproof brand-maroon CTA button (padding on the td so Outlook
// sizes it correctly) with the plain fallback link underneath.
function ctaHtml(url: string, label: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:24px auto 8px;">
      <tr>
        <td style="background-color:#5C0102; background-image:linear-gradient(135deg, #7A0203 0%, #5C0102 55%, #450001 100%); border-radius:8px; text-align:center; padding:14px 34px;">
          <a href="${url}" target="_blank" style="font-family:${EMAIL_FONT}; font-size:14px; font-weight:bold; letter-spacing:0.3px; color:#ffffff; text-decoration:none;">${label}</a>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 6px; font-family:${EMAIL_FONT}; font-size:12.5px; color:#6b7280; text-align:center;">O pindutin ang link: <a href="${url}" target="_blank" style="color:#5C0102; font-weight:bold; text-decoration:none;">${url}</a></p>`;
}

// Light labelled info strip (LRN, extra remarks, ...).
function infoRowHtml(html: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:18px 0;">
      <tr>
        <td style="background-color:#f7f6f8; border:1px solid #e5e2e6; border-radius:8px; padding:12px 16px; font-family:${EMAIL_FONT}; font-size:13.5px; line-height:1.6; color:#4b5563;">${html}</td>
      </tr>
    </table>`;
}

// Rejection reasons card — pale red panel with a strong red edge.
function reasonsCardHtml(listHtml: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:14px 0 18px;">
      <tr>
        <td style="background-color:#fef2f2; border-left:4px solid #b91c1c; border-radius:0 8px 8px 0; padding:16px 20px;">
          <ul style="margin:0; padding-left:18px; font-family:${EMAIL_FONT}; font-size:14px; line-height:1.7; color:#7f1d1d;">${listHtml}</ul>
        </td>
      </tr>
    </table>`;
}

// Context card — label/value rows summarising the application
// (position / party / school year).
function contextStripHtml(rows: Array<[string, string]>): string {
  const rowHtml = rows
    .map(
      ([label, value]) => `
              <tr>
                <td style="padding:9px 14px; font-family:${EMAIL_FONT}; font-size:10px; font-weight:bold; letter-spacing:2px; color:#8a8f98; width:132px; vertical-align:top; white-space:nowrap;">${label}</td>
                <td style="padding:9px 14px; font-family:${EMAIL_FONT}; font-size:13.5px; font-weight:bold; color:#27272a; vertical-align:top;">${value}</td>
              </tr>`,
    )
    .join("");
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 18px;">
      <tr>
        <td style="background-color:#faf9fa; border:1px solid #e9e5ea; border-radius:8px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rowHtml}</table>
        </td>
      </tr>
    </table>`;
}

// Strong red callout for tier-high (disqualifying) rejections.
function calloutHtml(html: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:16px 0;">
      <tr>
        <td style="background-color:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:14px 18px; font-family:${EMAIL_FONT}; font-size:14px; line-height:1.65; color:#7f1d1d;">${html}</td>
      </tr>
    </table>`;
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
      htmlContent = buildEmailHtml(
        subject,
        `
          ${pillHtml("APPROVED", "#15803d")}
          <p style="${P_STYLE}">Magandang araw, <strong style="color:#27272a;">${safeName}</strong>,</p>
          <p style="${P_STYLE}">Maligayang pagbati! Ang iyong candidacy application para sa posisyong <strong style="color:#27272a;">${safePosition}</strong> (${safeParty}) para sa school year <strong style="color:#27272a;">${safeYear}</strong> ay <strong style="color:#15803d;">APPROVED</strong> na ng Electoral Commission.</p>
          ${contextStripHtml([
            ["POSISYON", safePosition],
            ["PARTIDO", safeParty],
            ["SCHOOL YEAR", safeYear],
          ])}
          <p style="${P_STYLE}">Opisyal ka nang kandidato sa darating na halalan. Abangan ang mga susunod na anunsyo tungkol sa campaign period at mga patakaran ng halalan sa iyong SVoCK account.</p>
          ${ctaHtml(STUDENT_DASHBOARD_URL, "Buksan ang SVoCK Dashboard")}
          ${infoRowHtml(`LRN: <strong style="color:#27272a;">${safeLrn}</strong>`)}
          <p style="${P_STYLE}">Kung may katanungan ka, makipag-ugnayan sa Electoral Commission.</p>
          <p style="margin:18px 0 0; font-family:${EMAIL_FONT}; font-size:15px; line-height:1.65; color:#3f3f46;">Maraming salamat at nawa'y maging makabuluhan ang iyong paglilingkod.</p>
        `,
      );
      textContent =
        `Magandang araw, ${fullName || "Student"},\n\n` +
        `Maligayang pagbati! Ang iyong candidacy application para sa posisyong ${row.position} (${partyName}) para sa school year ${schoolYear} ay APPROVED na ng Electoral Commission.\n` +
        `Opisyal ka nang kandidato sa darating na halalan. Abangan ang mga susunod na anunsyo sa iyong SVoCK account.\n` +
        `Dashboard: ${STUDENT_DASHBOARD_URL}\n` +
        `LRN: ${lrn}\n\n` +
        `CNNHS-SVoCK Electoral Commission`;
    } else {
      // Subject is set on BOTH branches — rejected notices previously
      // went out with no subject line at all.
      subject = "SVoCK — Candidacy Application Rejected";
      const items = reasonItems(row.rejection_reason);
      const listHtml = items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
      const listText = items.map((item) => `  - ${item}`).join("\n");
      const details = (row.rejection_details ?? "").trim();

      // Tier-specific next steps: low = fixable (revise & resubmit within
      // the period), high = disqualifying for this election period.
      const nextStepHtml = row.rejection_tier === "high"
        ? calloutHtml(
          `Ang rejection na ito ay <strong style="color:#b91c1c;">disqualifying</strong> — hindi na muling maisusumite ang iyong candidacy application para sa school year na <strong style="color:#27272a;">${safeYear}</strong>.`,
        )
        : `<p style="${P_STYLE}">Maaari mong ayusin ang mga nabanggit at <strong style="color:#27272a;">muling magsumite</strong> ng candidacy application sa loob ng kasalukuyang election period.</p>
        ${ctaHtml(STUDENT_APPLY_URL, "Muling Mag-apply sa SVoCK")}`;
      const nextStepText = row.rejection_tier === "high"
        ? `Ang rejection na ito ay DISQUALIFYING — hindi na muling maisusumite ang iyong candidacy application para sa school year na ${schoolYear}.`
        : `Maaari mong ayusin ang mga nabanggit at muling magsumite ng candidacy application sa loob ng kasalukuyang election period.\nApply dito: ${STUDENT_APPLY_URL}`;

      htmlContent = buildEmailHtml(
        subject,
        `
          ${pillHtml("REJECTED", "#b91c1c")}
          <p style="${P_STYLE}">Magandang araw, <strong style="color:#27272a;">${safeName}</strong>,</p>
          <p style="${P_STYLE}">Paumanhin, ang iyong candidacy application para sa posisyong <strong style="color:#27272a;">${safePosition}</strong> (${safeParty}) para sa school year <strong style="color:#27272a;">${safeYear}</strong> ay <strong style="color:#b91c1c;">hindi naaprubahan (rejected)</strong> ng Electoral Commission.</p>
          ${contextStripHtml([
            ["POSISYON", safePosition],
            ["PARTIDO", safeParty],
            ["SCHOOL YEAR", safeYear],
          ])}
          <p style="margin:0 0 8px; font-family:${EMAIL_FONT}; font-size:15px; line-height:1.65; color:#3f3f46;">Narito ang mga dahilan ng desisyon:</p>
          ${reasonsCardHtml(listHtml)}
          ${details ? `<p style="margin:16px 0 8px; font-family:${EMAIL_FONT}; font-size:15px; line-height:1.65; color:#3f3f46;"><strong style="color:#27272a;">Karagdagang paliwanag mula sa Commission:</strong></p>
          ${infoRowHtml(escapeHtml(details))}` : ""}
          ${nextStepHtml}
          ${infoRowHtml(`LRN: <strong style="color:#27272a;">${safeLrn}</strong>`)}
          <p style="${P_STYLE}">Kung may katanungan ka tungkol sa desisyon, makipag-ugnayan sa Electoral Commission.</p>
          <p style="margin:18px 0 0; font-family:${EMAIL_FONT}; font-size:15px; line-height:1.65; color:#3f3f46;">Maraming salamat.</p>
        `,
      );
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
