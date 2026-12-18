import "jsr:@supabase/functions-js/edge-runtime.d.ts"
// Deployed alongside a copy of the repo-root duty-core.js (the briefing page's
// duty, FDP and FTL logic); it sets globalThis.DutyCore.
import "./duty-core.js"
// deno-lint-ignore no-explicit-any
const DutyCore = (globalThis as any).DutyCore

// Public, unauthenticated next-duty feed for a phone widget:
//   GET /functions/v1/next-duty/<token>
// The token is the only access control, so only its SHA-256 lives here. To rotate
// it, generate a new random token and replace this hash.
const TOKEN_SHA256 = "76f624f18076993a27cc55a5bd71c289b424d8b1bef19c3b532e08ef0043b510"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
// Used only server-side to read the merged roster from active-roster.
const UPLOAD_SECRET = Deno.env.get("UPLOAD_SECRET")!

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
}

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS })

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: HEADERS })

  const token = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? ""
  if (req.method !== "GET" || (await sha256Hex(token)) !== TOKEN_SHA256) return json({ error: "Not found" }, 404)

  const res = await fetch(`${SUPABASE_URL}/functions/v1/active-roster`, {
    headers: { Authorization: `Bearer ${UPLOAD_SECRET}` },
  })
  if (res.status === 404) return json(DutyCore.buildNextDuty({ legs: [], standby: [] }, Date.now()))
  if (!res.ok) return json({ error: "Roster unavailable" }, 502)

  return json(DutyCore.buildNextDuty(await res.json(), Date.now()))
})
