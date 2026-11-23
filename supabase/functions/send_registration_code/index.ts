// send_registration_code/index.ts
// =============================================================
// Registration email verification (OTP) — send half ("email me a code").
//
// Runs BEFORE any account exists, so there is no x-session-token: the
// function is verify_jwt = false (config.toml + deploy-time
// --no-verify-jwt) and the throttle rules below ARE the gate.
//
// Mirrors the proven send_password_reset house pattern (120):
//   * Service-role client for every read and mutation.
//   * sha256-hex derivation identical to the 022 session spine — the
//     plaintext code is never stored, only its SHA-256 (table 142).
//   * Brevo HTTP API delivery (hosted Deno Deploy blocks outbound SMTP
//     ports 25/465/587).  Secrets are SHARED with the reset flow —
//     BREVO_API_KEY / BREVO_SENDER_EMAIL must already be set.
//
// Difference vs send_password_reset — NO anti-enumeration contract.  A
// request for an email that already belongs to a students/adminprofiles
// row is rejected with 409: during registration "this email is taken" is
// actionable feedback, and the unique-constraint error on the eventual
// insert leaks exactly the same fact.  Throttling is therefore honest too
// (429 with a wait message) instead of the reset flow's silent ok:true.
//
// Contract summary:
//   200 { ok: true }                  code minted + emailed
//   400 { error }                     malformed email
//   409 { error }                     email already registered
//   429 { error }                     cooldown / daily cap
//   500/502 { error }                 operator problems (secrets, Brevo)
// =============================================================

/// <reference lib="deno.window" />
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// x-session-token stays in the allow-list (house CORS block) even though
// this pre-login function never reads it.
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

// Same unambiguous alphabet as the reset flow (no I/O/0/1 so the code
// survives being read off a phone screen) — uppercase-only, and
// verify_registration_email hashes upper(trim(code)) to match.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateVerificationCode(length = 8): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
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

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Throttles (shared quota with nothing — registration codes live in their
// own 142 table): at most one code per email per 2 minutes, at most 10 per
// email per rolling 24 hours — protects the Brevo free quota (300/day)
// from a scripted loop.  Unlike the reset flow these answer 429 explicitly:
// a visitor who must re-request deserves to know why nothing arrived.
const RESEND_COOLDOWN_MS = 2 * 60 * 1000;
const DAILY_CAP = 10;
// The code TTL.  A VERIFIED row's gate window is extended to +24h by the
// verify RPC (142) — this bounds only how long a code can be verified.
const CODE_TTL_MS = 15 * 60 * 1000;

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
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await req.json().catch(() => ({}));
    const rawEmail = typeof (body as { email?: unknown }).email === "string"
      ? ((body as { email: string }).email ?? "").trim()
      : "";

    if (!rawEmail || !EMAIL_PATTERN.test(rawEmail)) {
      return json(400, { error: "Please enter a valid email address." });
    }
    const email = rawEmail.toLowerCase();

    // 1) Registration is a claim on a FREE address — reject any email that
    //    already belongs to an account (students OR adminprofiles), exact
    //    match first, then lowercase fallback for mixed-case stored rows
    //    (the 001 unique constraints are case-sensitive).
    for (const attempt of [rawEmail, email]) {
      const { data: staff } = await adminClient
        .from("adminprofiles")
        .select("id")
        .eq("email", attempt)
        .maybeSingle();
      if (staff) {
        return json(409, { error: "This email is already registered. Please log in instead or use a different email." });
      }
      const { data: student } = await adminClient
        .from("students")
        .select("id")
        .eq("email", attempt)
        .maybeSingle();
      if (student) {
        return json(409, { error: "This email is already registered. Please log in instead or use a different email." });
      }
    }

    // 2) Throttles — explicit 429 so the form can show the wait.
    const since = (ms: number) => new Date(Date.now() - ms).toISOString();

    const { count: recentCount } = await adminClient
      .from("registration_email_codes")
      .select("id", { count: "exact", head: true })
      .eq("email", email)
      .gte("created_at", since(RESEND_COOLDOWN_MS));
    if ((recentCount ?? 0) > 0) {
      return json(429, { error: "A code was just sent to this email. Please wait 2 minutes before requesting another." });
    }

    const { count: dailyCount } = await adminClient
      .from("registration_email_codes")
      .select("id", { count: "exact", head: true })
      .eq("email", email)
      .gte("created_at", since(24 * 60 * 60 * 1000));
    if ((dailyCount ?? 0) >= DAILY_CAP) {
      return json(429, { error: "Too many codes requested for this email today. Please try again tomorrow." });
    }

    // 3) Only the newest code is ever verifiable: consume every previous
    //    UNVERIFIED row.  A VERIFIED row is left alone — it is the live
    //    insert gate and must survive a stray resend (142 lifecycle).
    await adminClient
      .from("registration_email_codes")
      .update({ consumed: true })
      .eq("email", email)
      .eq("verified", false)
      .eq("consumed", false);

    // 4) Best-effort hygiene: drop rows older than 7 days so the table
    //    stays small (throttles bound growth per email, not globally).
    try {
      await adminClient
        .from("registration_email_codes")
        .delete()
        .lt("created_at", since(7 * 24 * 60 * 60 * 1000));
    } catch (cleanupErr) {
      console.error("send_registration_code: cleanup failed", cleanupErr);
    }

    // 5) Mint + store (hash only) + audit.
    const code = generateVerificationCode(8);
    const codeHash = await sha256Hex(code);
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();

    const { error: insertError } = await adminClient
      .from("registration_email_codes")
      .insert({
        email,
        code_hash: codeHash,
        expires_at: expiresAt,
      });
    if (insertError) throw new Error(insertError.message);

    try {
      await adminClient.rpc("insert_audit_log_rpc", {
        p_actor_id: null,
        p_actor_name: email,
        p_actor_role: "system",
        p_action: "Registration Email Verification",
        p_details: "Verification code issued for a student registration email.",
        p_type: "info",
      });
    } catch (err) {
      // Audit is best-effort; never block the flow on it.  A plain
      // try/await/catch — the bundled supabase-js query builder does not
      // implement .catch() chaining.
      console.error("send_registration_code: audit log failed", err);
    }

    // 6) Deliver through Brevo (HTTP API — see header note).
    const brevoKey = Deno.env.get("BREVO_API_KEY");
    const senderEmail = Deno.env.get("BREVO_SENDER_EMAIL");
    const senderName = Deno.env.get("BREVO_SENDER_NAME") ?? "CNNHS-SVoCK";

    if (!brevoKey || !senderEmail) {
      console.error("send_registration_code: BREVO_API_KEY / BREVO_SENDER_EMAIL secrets are not set");
      return json(500, { error: "The email service is not configured. Please contact the administrator." });
    }

    const safeCode = escapeHtml(code);
    const htmlContent = `
      <p>Magandang araw,</p>
      <p>Nakatanggap kami ng request na gamitin ang email na ito sa pagrehistro sa SVoCK (CNNHS Student Online Voting &amp; Complaints Kiosk).</p>
      <p>Ilagay ang code na ito sa Student Registration page upang i-verify ang iyong email:</p>
      <p style="font-size:22px; font-weight:bold; letter-spacing:3px;">${safeCode}</p>
      <p>Ang code ay balido lamang sa loob ng 15 minuto.</p>
      <p>Kung hindi ikaw ang nag-request nito, maaari mong balewalain ang email na ito — walang account na gagawin.</p>
      <p>Maraming salamat.</p>
      <p><strong>CNNHS-SVoCK Electoral Commission</strong></p>
    `;
    const textContent =
      `Magandang araw,\n\n` +
      `Request na gamitin ang email na ito sa pagrehistro sa SVoCK.\n` +
      `Verification code: ${code}\n` +
      `Balido lamang sa loob ng 15 minuto.\n\n` +
      `Kung hindi ikaw ang nag-request nito, maaari mong balewalain ang email na ito.`;

    const brevoRes = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoKey,
        "accept": "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: rawEmail }],
        subject: "SVoCK Registration Verification Code",
        htmlContent,
        textContent,
      }),
    });

    if (!brevoRes.ok) {
      const detail = await brevoRes.text().catch(() => "");
      console.error(`send_registration_code: Brevo ${brevoRes.status}: ${detail}`);
      return json(502, { error: "Unable to send the verification code right now. Please try again later." });
    }

    return json(200, { ok: true });
  } catch (err) {
    console.error("send_registration_code error:", err);
    return json(500, { error: "Unexpected server error. Please try again later." });
  }
});
