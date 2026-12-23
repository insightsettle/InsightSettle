import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** What the payment page needs to show for an accepted quote. Never contains a provider name or a secret. */
export type CheckoutSession =
  | { mode: "simulated" }
  | { mode: "unavailable" }
  /** Two-step needed (extra protection) or a compliance review: no payment can be started; the message says why. */
  | { mode: "paused"; message: string }
  | {
      mode: "card_form"; publishableKey: string; amountMinor: number; currency: "SAR"; description: string;
      metadata: Record<string, string>; networks: string[]; returnPath: string;
    };

/** Buyer only. Decides, on the server, whether this quote is paid in the embedded card form (sandbox) or by the simulation. */
export const getCheckoutSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; quoteId: string }) => z.object({ dealId: z.string().uuid(), quoteId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }): Promise<CheckoutSession> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const { data: deal } = await admin.from("deals").select("id, ref, buyer_id").eq("id", data.dealId).maybeSingle();
    if (!deal || deal.buyer_id !== context.userId) throw new Error("Only the buyer can pay for this deal.");
    const { data: q } = await admin.from("fx_quotes").select("id, total, target_currency, expires_at, used_at, breakdown").eq("id", data.quoteId).eq("deal_id", deal.id).maybeSingle();
    if (!q || q.used_at || new Date(q.expires_at).getTime() <= Date.now()) throw new Error("Your exchange rate has expired. Please request a new quote.");
    // Before any card payment is created: the buyer's two-step (extra protection) and the AML money hold. Otherwise a held
    // party could still pay by card and the paid funds would wait for review outside the escrow flow.
    const { customerMoneyStepUp } = await import("@/lib/mfa.server");
    const stepUp = await customerMoneyStepUp(admin, context, "funding", 0);
    if (stepUp) return { mode: "paused", message: stepUp };
    const { data: parties } = await admin.from("deals").select("seller_id").eq("id", deal.id).maybeSingle();
    const { amlMoneyGate } = await import("@/lib/aml.server");
    const gate = await amlMoneyGate(admin, { userIds: [deal.buyer_id, parties?.seller_id], step: "funding", screenIfNever: [deal.buyer_id, parties?.seller_id].filter(Boolean), actorId: context.userId });
    if (!gate.ok) return { mode: "paused", message: gate.message };
    const { externalCheckoutFor, readMoyasarKeys } = await import("@/lib/finance/moyasar.server");
    const external = await externalCheckoutFor(admin, deal.id, q.id);
    if (external.blocked) return { mode: "unavailable" };
    if (!external.required) return { mode: "simulated" };
    const { assertTestKeys, toHalalas } = await import("@/lib/finance/moyasar");
    const { liveFlags } = await import("@/lib/finance/providers");
    const keys = readMoyasarKeys();
    try {
      // Sandbox only: test keys, SAR, live money locked.
      assertTestKeys(keys.publishable, keys.secret);
      if (liveFlags.payments || q.target_currency !== "SAR") return { mode: "unavailable" };
      const milestoneId: string | null = q.breakdown?.milestone?.id ?? null;
      const method = q.breakdown?.method;
      return {
        mode: "card_form",
        publishableKey: keys.publishable!,
        amountMinor: toHalalas(q.total),
        currency: "SAR",
        description: `INSIGHT deal ${deal.ref}`,
        metadata: { deal_id: deal.id, quote_id: q.id, ...(milestoneId ? { milestone_id: milestoneId } : {}) },
        // The quote was priced for one method; the form accepts only that card family.
        networks: method === "mada" ? ["mada"] : ["visa", "mastercard"],
        returnPath: "/api/public/payment-return",
      };
    } catch {
      return { mode: "unavailable" };
    }
  });
