// send_registration_code-test.ts
// =============================================================
// Deno tests for the `send_registration_code` edge function (142),
// driven over HTTP against a backgrounded `supabase functions serve`
// (the house edge-test pattern, same as create_sslg_adviser-test.ts).
//
// Run:      deno test --allow-all supabase/functions/tests/ --env-file .env.local
// Requires: `supabase functions serve` running.
//
// The function is PRE-LOGIN (verify_jwt = false): no session fixtures are
// needed — the throttle + already-registered rules ARE the contract:
//
//   (a) OPTIONS preflight            -> 200 + CORS headers
//   (b) missing / malformed email    -> 400
//   (c) already-registered email     -> 409 (seeded via service role;
//       needs SUPABASE_SERVICE_ROLE_KEY in the TEST env — the anon insert
//       gate (142 trigger) makes anonymous seeding impossible by design)
//   (d) fresh email                  -> 200 { ok: true }  (BREVO_API_KEY /
//       BREVO_SENDER_EMAIL must be set in the SERVE environment — one real
//       email is sent per run to a Date.now()-unique address)
//   (e) immediate repeat             -> 429 (2-minute cooldown)
//
// A missing server is a LOUD failure (house philosophy): a case that
// cannot run because its fixture/secret is absent fails with a usable
// message instead of silently passing.
// =============================================================

import { assert, assertEquals } from "jsr:@std/assert";

const FUNCTION_URL =
  Deno.env.get("FUNCTION_URL") ??
  "http://127.0.0.1:54321/functions/v1/send_registration_code";

const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";

const ORIGIN = "http://localhost:5173";

function jsonHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    Origin: ORIGIN,
  };
}

async function post(body: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(FUNCTION_URL, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify(body),
    });
  } catch (err) {
    // Pitfall 1: a missing server must fail loudly with a usable message.
    throw new Error(
      `Could not reach the served send_registration_code function at ${FUNCTION_URL}. ` +
      `Start it first: supabase functions serve  (error: ${(err as Error).message})`,
    );
  }
  return res;
}

async function options(): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(FUNCTION_URL, { method: "OPTIONS", headers: { Origin: ORIGIN } });
  } catch (err) {
    throw new Error(
      `Could not reach the served send_registration_code function at ${FUNCTION_URL}. ` +
      `Start it first: supabase functions serve  (error: ${(err as Error).message})`,
    );
  }
  return res;
}

Deno.test("(a) OPTIONS preflight answers 200 with CORS headers", async () => {
  const res = await options();
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("access-control-allow-origin"), "*");
});

Deno.test("(b) missing or malformed email answers 400", async () => {
  const missing = await post({});
  assertEquals(missing.status, 400);
  const body = await missing.json();
  assert(typeof body.error === "string" && body.error.length > 0);

  const malformed = await post({ email: "not-an-email" });
  assertEquals(malformed.status, 400);
});

// Case (c) needs a real students row; only the service role can create one
// because the 142 trigger gates anonymous inserts.  Skipped loudly when the
// key is absent from the test environment.
Deno.test(
  "(c) an already-registered email answers 409 with the taken message",
  { ignore: !SERVICE_ROLE_KEY || !SUPABASE_URL },
  async () => {
    if (!SERVICE_ROLE_KEY || !SUPABASE_URL) {
      console.warn(
        "send_registration_code-test: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — " +
        "case (c) cannot seed its fixture and was skipped.",
      );
      return;
    }

    const email = `taken.test.${Date.now()}@cnnhs.test`;
    let seeded = false;

    // Seed a students row AS the service role — the 142 anon insert gate is
    // role-scoped ('anon' only), so this insert is untouched by it.
    const seedRes = await fetch(`${SUPABASE_URL}/rest/v1/students`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        first_name: "Taken",
        last_name: "Fixture",
        grade_level: "Grade 7",
        gender: "Female",
        birthdate: "2012-05-01",
        lrn: `${String(Date.now()).slice(-12)}`, // 12 digits, unique per run
        email,
      }),
    });
    assert(seedRes.ok, `fixture seed failed: ${seedRes.status} ${await seedRes.text()}`);
    seeded = true;

    try {
      const res = await post({ email });
      assertEquals(res.status, 409);
      const body = await res.json();
      assert(/already registered/i.test(body.error));
    } finally {
      // Keep the roster clean (service-role delete bypasses RLS).
      if (seeded) {
        await fetch(`${SUPABASE_URL}/rest/v1/students?email=eq.${encodeURIComponent(email)}`, {
          method: "DELETE",
          headers: {
            apikey: SERVICE_ROLE_KEY,
            Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
          },
        });
      }
    }
  },
);

// Cases (d) + (e) share one Date.now()-unique address: (d) sends the code
// (one real Brevo email), (e) proves the cooldown.  They must run in order
// in the same file — Deno runs file tests sequentially by default.
const freshEmail = `fresh.test.${Date.now()}@cnnhs.test`;

Deno.test("(d) a fresh email answers 200 ok and mints a code", async () => {
  const res = await post({ email: freshEmail });
  if (res.status === 500) {
    const body = await res.json();
    if (/email service is not configured/i.test(body.error ?? "")) {
      throw new Error(
        "The serving environment has no BREVO_API_KEY / BREVO_SENDER_EMAIL secrets. " +
        "Set them (supabase secrets set ...) and re-run — case (d) cannot pass without a mailer.",
      );
    }
  }
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
});

Deno.test("(e) an immediate repeat for the same email hits the 2-minute cooldown (429)", async () => {
  const res = await post({ email: freshEmail });
  assertEquals(res.status, 429);
  const body = await res.json();
  assert(/wait 2 minutes/i.test(body.error));
});
