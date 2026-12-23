import { createFileRoute } from "@tanstack/react-router";

/**
 * Where the embedded card form sends the buyer's browser after a sandbox card payment (?id=<provider payment id>).
 * Nothing in the query string is trusted: the payment is fetched from the provider with the server key and verified
 * (paid, amount, currency, deal and quote) before the existing funding function runs. Idempotent per provider payment.
 */
export const Route = createFileRoute("/api/public/payment-return")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const id = new URL(request.url).searchParams.get("id") ?? "";
        // Unverified return: Home with a marker so the "install the app" popup does not open over it.
        let target = "/dashboard?payment=unverified";
        try {
          const { handleMoyasarPayment } = await import("@/lib/finance/moyasar.server");
          const r = await handleMoyasarPayment(id, "callback");
          if (r.dealRef) {
            const result = r.outcome === "applied" ? "ok" : r.outcome === "failed" ? "failed" : r.outcome === "pending" || r.outcome === "processing" ? "pending" : "review";
            const q = new URLSearchParams({ result });
            if (r.outcome === "applied" && r.transactionId) q.set("tx", r.transactionId);
            if (r.method) q.set("m", r.method);
            target = `/pay/${encodeURIComponent(r.dealRef)}?${q.toString()}`;
          }
        } catch (e) {
          console.error("payment return could not be verified", e instanceof Error ? e.message : "error");
        }
        return new Response(null, { status: 302, headers: { location: target, "cache-control": "no-store" } });
      },
    },
  },
});
