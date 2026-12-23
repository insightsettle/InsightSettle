import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { PARTY_EVENTS, STAFF_ALERT_EVENTS, partyNotice } from "@/lib/party-notice";

/**
 * Notifies the other party (and the Insight team for evidence and help requests) about something a party did on a deal.
 * Security review F-14: the title comes from a fixed server template; the party's words appear only as a labelled quote,
 * so a party cannot send a message that looks like it came from Insight. Rate-limited per user and deal.
 */
export const notifyDealActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; event: (typeof PARTY_EVENTS)[number]; excerpt?: string | null }) =>
    z.object({ dealId: z.string().uuid(), event: z.enum(PARTY_EVENTS), excerpt: z.string().max(600).nullable().optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const [{ supabaseAdmin }, notify] = await Promise.all([
      import("@/integrations/supabase/client.server"),
      import("@/lib/notify.server"),
    ]);
    const admin = supabaseAdmin as any;
    const { data: deal, error } = await admin.from("deals").select("id, ref, buyer_id, seller_id").eq("id", data.dealId).maybeSingle();
    if (error) throw error;
    if (!deal) return { delivered: 0 };
    if (deal.buyer_id !== context.userId && deal.seller_id !== context.userId) throw new Error("Forbidden");

    const { allowRequest, LIMITS } = await import("@/lib/rate-limit.server");
    if (!(await allowRequest(admin, context.userId, `notify:${deal.id}`, LIMITS.partyNotify))) return { delivered: 0, limited: true };

    const side = deal.buyer_id === context.userId ? "buyer" : "seller";
    const notice = partyNotice(data.event, side, deal.ref, data.excerpt);
    const result = await notify.notifyUsers(admin, {
      dealId: deal.id, dealRef: deal.ref, title: notice.title, body: notice.body, kind: notice.kind,
      recipients: [deal.buyer_id, deal.seller_id], excludeUserId: context.userId,
    });
    if (STAFF_ALERT_EVENTS.includes(data.event)) {
      await notify.notifyUsers(admin, {
        dealId: deal.id, title: notice.title, body: notice.body, kind: "staff", recipients: await notify.staffUserIds(admin),
      });
    }
    return result;
  });
