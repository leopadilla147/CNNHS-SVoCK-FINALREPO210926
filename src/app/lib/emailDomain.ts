// emailDomain.ts
// =============================================================
// Registration email-domain deliverability pre-check (client-side).
//
// The emailed OTP code (142) is the real proof that a mailbox exists — a
// non-existent mailbox never receives the code and can never register.
// This module is the INSTANT half of that guarantee: while the visitor
// types, the domain's mail records are looked up so a typo like
// "gmial.com" is flagged before a code is ever sent and waited on.
//
// Why DNS-over-HTTPS: a browser cannot do MX lookups directly, but the
// public JSON resolvers (dns.google, cloudflare-dns.com) answer with
// permissive CORS.  PRIVACY: only the DOMAIN of the address is sent to
// the resolver — never the local part, never the full address.
//
// Verdict contract (three-valued on purpose):
//   true  - the domain can receive mail (MX present, or A/AAAA present —
//           RFC 5321 §5.1 "implicit MX": small domains sometimes accept
//           mail on their own address with no MX at all)
//   false - the domain cannot receive mail (NXDOMAIN, or no MX and no
//           address record)
//   null  - lookup failed (offline, blocked, malformed host) — treated as
//           "unknown, do not block"; the OTP flow catches what this
//           pre-check could not.
// =============================================================

export type EmailDomainVerdict = true | false | null;

interface DohResponse {
  /** 0 = NOERROR, 3 = NXDOMAIN (per RFC 1035 RCODEs). */
  Status?: number;
  Answer?: Array<{ name: string; type: number; data: string }>;
}

// Both resolvers speak the same JSON DNS shape; cloudflare-dns.com requires
// the application/dns-json accept header (dns.google tolerates it too).
const DNS_JSON_ACCEPT = "application/dns-json";
const LOOKUP_TIMEOUT_MS = 5000;

const resolverUrls = (domain: string, type: "MX" | "A" | "AAAA"): string[] => [
  `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`,
  `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`,
];

async function queryDnsJson(url: string): Promise<DohResponse | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: DNS_JSON_ACCEPT },
    });
    if (!res.ok) return null;
    return (await res.json()) as DohResponse;
  } catch {
    // Network error, CORS block, or the 5s abort — all collapse to "this
    // resolver answered nothing usable".
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** Try every public resolver; null only when ALL of them fail. */
async function resolveRecords(
  domain: string,
  type: "MX" | "A" | "AAAA",
): Promise<DohResponse | null> {
  for (const url of resolverUrls(domain, type)) {
    const response = await queryDnsJson(url);
    if (response) return response;
  }
  return null;
}

const TYPE_MX = 15;
const TYPE_A = 1;
const TYPE_AAAA = 28;

const hasRecord = (response: DohResponse | null, types: number[]): boolean =>
  Boolean(response?.Answer?.some((entry) => types.includes(entry.type)));

/**
 * The domain half of an email address, lowercased and host-shape-checked.
 * Returns null for anything that is not a plain ASCII hostname (raw UTF-8
 * domains would need IDNA punycoding before DNS — those are skipped and
 * resolve to the "unknown" verdict instead of a false block).
 */
export function extractEmailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at === -1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
    return null;
  }
  return domain;
}

// Verdicts are per-domain and stable for the session — one real lookup per
// distinct domain, however many times the visitor re-types the address.
const verdictCache = new Map<string, EmailDomainVerdict>();

export async function checkEmailDomainDeliverable(email: string): Promise<EmailDomainVerdict> {
  const domain = extractEmailDomain(email);
  if (!domain) return null;

  const cached = verdictCache.get(domain);
  if (cached !== undefined) return cached;

  // MX first: mail exchangers are the normal "this domain gets email" signal.
  const mx = await resolveRecords(domain, "MX");
  if (!mx) return null; // every resolver failed — unknown, never a block

  let verdict: EmailDomainVerdict;
  if (mx.Status === 3) {
    // NXDOMAIN: the domain does not exist at all (the classic typo case).
    verdict = false;
  } else if (hasRecord(mx, [TYPE_MX])) {
    verdict = true;
  } else {
    // No MX records: RFC 5321 §5.1 implicit MX — the domain's own A/AAAA
    // record may still accept mail.
    const address = await resolveRecords(domain, "A");
    if (!address) return null;
    verdict = hasRecord(address, [TYPE_A, TYPE_AAAA]);
  }

  // Cache only definite verdicts; "unknown" re-queries on the next attempt.
  if (verdict !== null) verdictCache.set(domain, verdict);
  return verdict;
}
