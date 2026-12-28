const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, getpaid-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
}
const encoder = new TextEncoder()
const projectRef = "feymsgkdgmqpjvetgqhc"

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  })
}
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
}
async function verifySignature(rawBody: string, signatureHeader: string, secret: string): Promise<boolean> {
  if (!secret.startsWith("whsec_") || signatureHeader.length > 1024) return false
  const parts = new Map(signatureHeader.split(",").map(part => {
    const [key, value] = part.trim().split("=", 2)
    return [key, value] as [string, string]
  }))
  const timestamp = parts.get("t") ?? ""
  const signature = parts.get("v1") ?? ""
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`)))
  const expected = hex(digest)
  const actual = signature.toLowerCase()
  if (expected.length !== actual.length) return false
  let difference = 0
  for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index)
  return difference === 0
}
async function supabaseRequest(path: string, serviceKey: string, init?: RequestInit): Promise<Response> {
  const baseUrl = Deno.env.get("SUPABASE_URL") ?? ""
  return fetch(new URL(`/rest/v1/${path}`, baseUrl), {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  })
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders })
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" })

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? ""
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  const webhookSecret = Deno.env.get("GETPAID_WEBHOOK_SECRET") ?? ""
  let projectHost = ""
  try { projectHost = new URL(supabaseUrl).hostname } catch { /* checked below */ }
  if (projectHost !== `${projectRef}.supabase.co` || !serviceKey || !webhookSecret.startsWith("whsec_")) {
    return json(503, { error: "webhook_not_configured" })
  }

  const rawBody = await request.text()
  if (!await verifySignature(rawBody, request.headers.get("getpaid-signature") ?? "", webhookSecret)) {
    return json(400, { error: "invalid_signature" })
  }

  let event: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { error: "invalid_event" })
    event = parsed as Record<string, unknown>
  } catch {
    return json(400, { error: "invalid_json" })
  }

  const eventType = typeof event.type === "string" ? event.type : ""
  if (!["payment.succeeded", "payment.failed"].includes(eventType)) return json(200, { received: true, ignored: true })

  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {}
  const payment = data.object && typeof data.object === "object" ? data.object as Record<string, unknown> : {}
  const metadata = payment.metadata && typeof payment.metadata === "object" ? payment.metadata as Record<string, unknown> : {}
  const paymentId = typeof metadata.coursePaymentId === "string" ? metadata.coursePaymentId : ""
  // GetPaid's dashboard "Send test event" uses a synthetic payment with no CarePath metadata.
  // Acknowledge that signed diagnostic event without ever granting course access.
  if (!paymentId && data.test === true) {
    return json(200, { received: true, ignored: true, reason: "dashboard_test_event_without_course_payment_reference" })
  }
  const providerId = typeof payment.id === "string" ? payment.id : ""
  const amount = Number(payment.amount)
  const status = typeof payment.status === "string" ? payment.status.toLowerCase() : ""
  const currency = typeof payment.currency === "string" ? payment.currency.toUpperCase() : "RWF"
  const method = typeof payment.method === "string" ? payment.method.toLowerCase() : ""

  if (!/^[0-9a-f-]{36}$/i.test(paymentId) || !providerId || !Number.isSafeInteger(amount) || amount < 100 || amount > 10_000_000 || currency !== "RWF") {
    return json(400, { error: "invalid_payment_details" })
  }
  if (eventType === "payment.succeeded" && status !== "succeeded") return json(400, { error: "payment_status_mismatch" })
  if (eventType === "payment.failed" && status !== "failed") return json(400, { error: "payment_status_mismatch" })
  if (!["mtn", "airtel", "mtn_momo", "airtel_money"].includes(method)) return json(400, { error: "unsupported_payment_method" })

  const lookup = await supabaseRequest(
    `course_payments?id=eq.${encodeURIComponent(paymentId)}&provider=eq.GETPAID&select=id,enrollment_id,amount,provider_reference,payment_method,status`,
    serviceKey,
    { method: "GET" },
  )
  if (!lookup.ok) return json(503, { error: "payment_lookup_failed" })
  const rows = await lookup.json() as Array<Record<string, unknown>>
  const stored = rows[0]
  if (!stored) return json(200, { received: true, ignored: true })
  if (Number(stored.amount) !== amount || (stored.provider_reference && stored.provider_reference !== providerId)) {
    return json(400, { error: "payment_mismatch" })
  }
  const expectedMethod = stored.payment_method === "MTN_MOMO" ? ["mtn", "mtn_momo"]
    : stored.payment_method === "AIRTEL_MONEY" ? ["airtel", "airtel_money"] : []
  if (method && expectedMethod.length && !expectedMethod.includes(method)) return json(400, { error: "payment_method_mismatch" })

  const nextStatus = eventType === "payment.succeeded" ? "SUCCESS" : "FAILED"
  const alreadySucceeded = stored.status === "SUCCESS"
  const summary = {
    eventId: typeof event.id === "string" ? event.id : null,
    eventType,
    paymentId: providerId,
    reference: typeof payment.reference === "string" ? payment.reference : null,
    status,
    amount,
    currency,
    method: method || null,
    settledAt: typeof payment.settledAt === "string" ? payment.settledAt : null,
    failureReason: typeof payment.failureReason === "string" ? payment.failureReason.slice(0, 240) : null,
  }

  if (!alreadySucceeded) {
    const filter = nextStatus === "FAILED" ? "&status=neq.SUCCESS" : ""
    const update = await supabaseRequest(
      `course_payments?id=eq.${encodeURIComponent(paymentId)}${filter}`,
      serviceKey,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: nextStatus,
          provider_reference: providerId,
          checkout_reference: summary.reference,
          provider_payload: summary,
          verified_at: nextStatus === "SUCCESS" ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        }),
      },
    )
    if (!update.ok) return json(503, { error: "payment_update_failed" })
  }

  if (nextStatus === "SUCCESS" || alreadySucceeded) {
    const enrollmentId = String(stored.enrollment_id ?? "")
    if (!/^\d{1,20}$/.test(enrollmentId)) return json(503, { error: "enrollment_reference_invalid" })
    const enrollmentUpdate = await supabaseRequest(
      `enrollments?id=eq.${encodeURIComponent(enrollmentId)}&status=eq.PENDING`,
      serviceKey,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "APPROVED", updated_at: new Date().toISOString() }),
      },
    )
    if (!enrollmentUpdate.ok) return json(503, { error: "enrollment_update_failed" })
  }

  return json(200, { received: true, processed: true, status: alreadySucceeded ? "SUCCESS" : nextStatus })
})
