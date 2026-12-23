import { createFileRoute } from "@tanstack/react-router";

import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Scheduled job (every 10 minutes): runs the automatic release after the inspection period, then lets the
 * simulated payment provider confirm any simulated transaction still processing, and retries sandbox card payments
 * whose apply was interrupted (staff are alerted if one stays unapplied), then the AML jobs (screening of new parties,
 * periodic rescreen, transaction-monitoring alerts).
 * Called only by the scheduled job (cron secret required).
 */
export const Route = createFileRoute("/api/public/auto-release")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const [{ supabaseAdmin }, notify, { sweepSimulatedTransactions }] = await Promise.all([
            import("@/integrations/supabase/client.server"),
            import("@/lib/notify.server"),
            import("@/lib/settlement.server"),
          ]);
          const admin = supabaseAdmin as any;
          const { sweepAuctionDeadlines } = await import('@/lib/auction-deadlines.server');
          const auctions = await sweepAuctionDeadlines(admin);
          const { data: started, error } = await admin.rpc("run_auto_release");
          if (error) throw error;
          const { correctAutoReleaseFigures } = await import("@/lib/auto-release-figures.server");
          const netted = await correctAutoReleaseFigures(admin);
          const { runMilestoneJobs } = await import("@/lib/milestones.server");
          const milestones = await runMilestoneJobs(admin, notify);
          const confirmed = await sweepSimulatedTransactions(admin, notify);
          // Sandbox card payments verified at the provider but left unapplied by an interrupted attempt.
          const { sweepStaleMoyasarPayments } = await import("@/lib/finance/moyasar.server");
          const cardPayments = await sweepStaleMoyasarPayments().catch((e) => { console.error("card payment sweep failed", e instanceof Error ? e.message : "error"); return null; });
          // AML: onboarding screening of new parties, periodic rescreen by risk rating, monitoring rules → alerts.
          const { runAmlJobs } = await import("@/lib/aml.server");
          const aml = await runAmlJobs(admin, notify).catch((e) => { console.error("aml jobs failed", e instanceof Error ? e.message : "error"); return null; });
          return Response.json({ ok: true, started: started ?? 0, netted, milestones, confirmed, auctions, cardPayments, aml });
        } catch (e) {
          console.error("auto-release job failed", e);
          return Response.json({ ok: false }, { status: 500 });
        }
      },
    },
  },
});
