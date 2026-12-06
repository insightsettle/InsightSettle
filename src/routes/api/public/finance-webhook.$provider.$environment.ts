import { createFileRoute } from "@tanstack/react-router";

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * Provider webhook endpoint (one URL per provider and environment).
 * Built: Moyasar, sandbox only (payment_paid, payment_failed, payment_refunded, payment_voided and the one-time
 * webhook_verification code). The secret token is compared in constant time, live events are refused, and the payment
 * is always fetched again from the provider before anything is done. Every other provider, and production, is refused.
 */
export const Route = createFileRoute("/api/public/finance-webhook/$provider/$environment")({
  server: {
    handlers: {
      POST: async ({ params, request }) => {
        const valid = /^[a-z][a-z0-9_]{1,30}$/.test(params.provider) && ["sandbox", "production"].includes(params.environment);
        if (!valid) return json({ accepted: false, reason: "unknown_endpoint" }, 404);
        if (params.provider !== "moyasar") return json({ accepted: false, reason: "adapter_not_built" }, 501);
        if (params.environment !== "sandbox") return json({ accepted: false, reason: "production_locked" }, 501);

        const raw = await request.text();
        if (raw.length > 200_000) return json({ accepted: false, reason: "too_large" }, 413);
        let body: any;
        try { body = JSON.parse(raw); } catch { return json({ accepted: false, reason: "malformed_event" }, 400); }

        const [{ checkWebhook, sanitizePayment, webhookReply }, { readMoyasarKeys, handleMoyasarPayment }] = await Promise.all([import("@/lib/finance/moyasar"), import("@/lib/finance/moyasar.server")]);
        const decision = await checkWebhook(body, readMoyasarKeys().webhookSecret);
        if (!decision.ok) return json({ accepted: false, reason: decision.reason }, decision.status);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any;
        // The secret token is never stored, nor the card token, transaction URL or issuer details of the payment.
        const { secret_token: _token, ...rest } = body;
        const payload = decision.kind === "payment" ? { ...rest, data: sanitizePayment(rest.data) } : rest;
        const event = {
          provider: "moyasar", environment: "sandbox", event_id: decision.eventId,
          event_type: decision.kind === "verification" ? "webhook_verification" : decision.type,
          provider_payment_id: decision.kind === "payment" ? decision.paymentId : null,
          outcome: decision.kind === "payment" ? "received" : decision.kind, payload,
        };
        const ins = await admin.from("provider_webhook_events").insert(event);
        if (ins.error && String(ins.error.code) !== "23505") return json({ accepted: false, reason: "storage_error" }, 500);
        if (decision.kind !== "payment") return json({ accepted: true }, 200);
        try {
          const r = await handleMoyasarPayment(decision.paymentId, "webhook");
          await admin.from("provider_webhook_events").update({ outcome: r.outcome }).eq("provider", "moyasar").eq("event_id", decision.eventId);
          // `processing` (another request is applying this payment right now) answers 503 so the provider retries.
          const reply = webhookReply(r.outcome);
          return json(reply.body, reply.status);
        } catch (e) {
          // A non-2xx reply makes the provider retry later; the path is idempotent.
          console.error("provider webhook could not be processed", e instanceof Error ? e.message : "error");
          return json({ accepted: false, reason: "temporary_error" }, 500);
        }
      },
    },
  },
});
