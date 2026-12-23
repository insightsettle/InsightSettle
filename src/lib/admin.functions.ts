import { createServerFn } from "@tanstack/react-start";
import { levelFromRoles, STAFF_LEVELS, STAFF_ROLE_NAMES } from "@/lib/staff-levels";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const dealStatuses = [
  "pending_funding",
  "held",
  "delivered",
  "under_review",
  "released",
  "refunded",
  "disputed",
] as const;

async function assertStaff(context: { supabase: any; userId: string; claims?: any }, capability: "read" | "support" | "finance" | "admin" = "read") {
  const { requireStaffAccess } = await import("@/lib/staff-auth.server");
  return requireStaffAccess(context, capability);
}

export type PlatformUser = {
  id: string;
  email: string | null;
  fullName: string | null;
  phone: string | null;
  verificationStatus: string;
  accountState?: string;
  createdAt: string;
  lastSignInAt: string | null;
  isStaff: boolean;
  staffLevel: import("@/lib/staff-levels").StaffLevel | null;
  dealCount: number;
  dealValue: number;
  businessStatus?: string | undefined;
  payoutVerified?: boolean;
  hasPayout?: boolean;
};

export const listPlatformUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PlatformUser[]> => {
    const admin = await assertStaff(context);
    const { data: authData, error: authError } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });
    if (authError) throw authError;
    const { data: profiles } = await admin.from("profiles").select("*");
    const { data: roles } = await admin.from("user_roles").select("user_id, role");
    const { data: deals } = await admin.from("deals").select("buyer_id, seller_id, amount");
    const [{ data: businesses }, { data: payouts }] = await Promise.all([admin.from('business_profiles').select('user_id,verification_status'), admin.from('payout_accounts').select('user_id,verified')]);

    return authData.users.map((u) => {
      const profile = profiles?.find((p) => p.id === u.id);
      const mine = (deals ?? []).filter((d) => d.buyer_id === u.id || d.seller_id === u.id);
      return {
        id: u.id,
        email: u.email ?? null,
        fullName: profile?.full_name ?? (u.user_metadata?.["full_name"] as string) ?? null,
        phone: profile?.phone ?? null,
        verificationStatus: profile?.verification_status ?? "pending",
        businessStatus: businesses?.find((b) => b.user_id === u.id)?.verification_status,
        hasPayout: payouts?.some((p) => p.user_id === u.id) ?? false,
        payoutVerified: payouts?.find((p) => p.user_id === u.id)?.verified ?? false,
        accountState: (profile as { account_state?: string } | undefined)?.account_state ?? "active",
        createdAt: u.created_at,
        lastSignInAt: u.last_sign_in_at ?? null,
        isStaff: levelFromRoles((roles ?? []).filter((r) => r.user_id === u.id).map((r) => String(r.role))) !== null,
        staffLevel: levelFromRoles((roles ?? []).filter((r) => r.user_id === u.id).map((r) => String(r.role))),
        dealCount: mine.length,
        dealValue: mine.reduce((s, d) => s + Number(d.amount), 0),
      };
    });
  });

/** Whether the acting staff member may see AML details (support level may not). */
async function actorSeesAml(context: any) {
  const [{ staffLevelFor }, { canReadAml }] = await Promise.all([import("@/lib/staff-auth.server"), import("@/lib/aml/access")]);
  return canReadAml(await staffLevelFor(context));
}

export const setVerificationStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { userId: string; status: string }) =>
    z
      .object({ userId: z.string().uuid(), status: z.enum(["pending", "verified", "rejected"]) })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = (await assertStaff(context, "support")) as any;
    if (data.userId === context.userId) throw new Error("You cannot change your own verification status. Ask another staff member.");
    const { data: before, error: readError } = await admin.from("profiles").select("verification_status").eq("id", data.userId).maybeSingle();
    if (readError) throw readError;
    if (!before) throw new Error("Member not found.");
    if (data.status === "verified") {
      // AML: identity verification screens the person (and any business, authorised person and payout holder).
      const [{ screenBeforeVerification }, notify] = await Promise.all([import("./aml.server"), import("./notify.server")]);
      await screenBeforeVerification(admin, data.userId, "identity_verification", context.userId, notify, { actorSeesAml: await actorSeesAml(context) });
    }
    const { error } = await admin
      .from("profiles")
      .update({ verification_status: data.status })
      .eq("id", data.userId);
    if (error) throw error;
    // F-08: an explicit, attributed record of who changed a member's KYC status and when.
    const { error: auditError } = await admin.from("audit_logs").insert({
      user_id: context.userId, action: "KYC_STATUS_SET", entity: "profiles", entity_id: data.userId,
      old_value: { verification_status: before.verification_status }, new_value: { verification_status: data.status },
    });
    if (auditError) throw auditError;
    return { ok: true };
  });

/** Admin only: set a team member's permission level (none, view only, support, finance, operations, admin). Audited. */
export const setStaffRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ userId: z.string().uuid(), level: z.enum(["none", ...STAFF_LEVELS]), reason: z.string().trim().min(3).max(500) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "admin");
    // Nobody changes their own level, in any direction (a self re-save could hide who granted the access).
    if (data.userId === context.userId) throw new Error("You cannot change your own staff level. Ask another admin.");
    const { data: current, error: readError } = await admin.from("user_roles").select("user_id, role").in("role", [...STAFF_ROLE_NAMES]);
    if (readError) throw readError;
    const before = levelFromRoles((current ?? []).filter((r: any) => r.user_id === data.userId).map((r: any) => String(r.role)));
    const admins = new Set((current ?? []).filter((r: any) => r.role === "admin" || r.role === "super_admin").map((r: any) => r.user_id));
    if ((before ?? "none") === data.level) throw new Error("This person already has that staff level. Nothing was changed.");
    if (before === "admin" && data.level !== "admin" && admins.size <= 1) throw new Error("At least one admin must remain.");
    const { writeStaffLevel } = await import("@/lib/staff-level.server");
    await writeStaffLevel(admin, {
      actorId: context.userId, userId: data.userId, level: data.level, reason: data.reason, before: before ?? "none",
      currentRoles: (current ?? []).filter((r: any) => r.user_id === data.userId).map((r: any) => String(r.role)),
    });
    return { ok: true, level: data.level };
  });

export const verifyBusinessProfile = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ userId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "support");
    const [{ verifyMemberRecord }, { screenBeforeVerification }, notify] = await Promise.all([import('./staff-verification.server'), import('./aml.server'), import('./notify.server')]);
    await screenBeforeVerification(admin, data.userId, 'business_verification', context.userId, notify, { actorSeesAml: await actorSeesAml(context) });
    return verifyMemberRecord(admin, context.userId, data.userId, 'business', false);
  });

export const verifyPayoutAccount = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ userId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "finance");
    const [{ verifyMemberRecord }, { getPaymentProvider }, { screenBeforeVerification }, notify] = await Promise.all([import('./staff-verification.server'), import('./payment-provider.server'), import('./aml.server'), import('./notify.server')]);
    await screenBeforeVerification(admin, data.userId, 'payout_verification', context.userId, notify, { actorSeesAml: await actorSeesAml(context) });
    return verifyMemberRecord(admin, context.userId, data.userId, 'payout', !getPaymentProvider().connected);
  });

export type AdminDeal = {
  id: string;
  ref: string;
  title: string;
  description: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
  dueAt: string | null;
  createdByName: string | null;
  createdByEmail: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  sellerName: string | null;
  sellerEmail: string | null;
  counterpartyEmail: string | null;
  feeOverridePercent: number | null;
  feeOverrideFlat: number | null;
  feeOverrideNote: string | null;
  disputedReason: string | null;
  frozen?: boolean;
};

type Directory = Map<string, { name: string | null; email: string | null }>;

async function buildDirectory(admin: any): Promise<Directory> {
  const { data: authData } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const { data: profiles } = await admin.from("profiles").select("id, full_name");
  const map: Directory = new Map();
  for (const u of authData?.users ?? []) {
    const profile = profiles?.find((p: { id: string }) => p.id === u.id);
    map.set(u.id, {
      name: profile?.full_name ?? (u.user_metadata?.["full_name"] as string) ?? null,
      email: u.email ?? null,
    });
  }
  return map;
}

function mapDeal(row: any, dir: Directory): AdminDeal {
  const who = (id: string | null) => (id ? dir.get(id) : undefined);
  return {
    id: row.id,
    ref: row.ref,
    title: row.title,
    description: row.description ?? "",
    amount: Number(row.amount),
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
    dueAt: row.due_at ?? null,
    createdByName: who(row.created_by)?.name ?? null,
    createdByEmail: who(row.created_by)?.email ?? null,
    buyerName: who(row.buyer_id)?.name ?? null,
    buyerEmail: who(row.buyer_id)?.email ?? null,
    sellerName: who(row.seller_id)?.name ?? null,
    sellerEmail: who(row.seller_id)?.email ?? null,
    counterpartyEmail: row.counterparty_email ?? null,
    feeOverridePercent: row.fee_override_percent === null ? null : Number(row.fee_override_percent),
    feeOverrideFlat: row.fee_override_flat === null ? null : Number(row.fee_override_flat),
    feeOverrideNote: row.fee_override_note ?? null,
    disputedReason: row.disputed_reason ?? null,
    frozen: !!row.frozen,
  };
}

export const listAllDeals = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminDeal[]> => {
    const admin = await assertStaff(context);
    const dir = await buildDirectory(admin);
    const { data, error } = await admin
      .from("deals")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((row: any) => mapDeal(row, dir));
  });

export const getDealForStaff = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { ref: string }) => z.object({ ref: z.string().min(3) }).parse(input))
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context);
    const dir = await buildDirectory(admin);
    const { data: row, error } = await admin
      .from("deals")
      .select("*")
      .eq(z.string().uuid().safeParse(data.ref).success ? "id" : "ref", data.ref)
      .maybeSingle();
    if (error) throw error;
    if (!row) return null;
    const { data: events } = await admin
      .from("deal_events")
      .select("*")
      .eq("deal_id", row.id)
      .order("created_at", { ascending: true });
    const { data: messages } = await admin
      .from("deal_messages")
      .select("*")
      .eq("deal_id", row.id)
      .order("created_at", { ascending: true });
    return {
      deal: mapDeal(row, dir),
      events: (events ?? []).map((e: any) => ({
        id: e.id,
        title: e.title,
        note: e.note ?? null,
        createdAt: e.created_at,
        actorName: e.actor_id ? (dir.get(e.actor_id)?.name ?? null) : null,
      })),
      messages: (messages ?? []).map((m: any) => ({
        id: m.id,
        body: m.body,
        authorName: m.author_name,
        authorKind: m.author_kind,
        createdAt: m.created_at,
      })),
    };
  });

export const setDealStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; status: string; reason: string }) =>
    z
      .object({
        dealId: z.string().uuid(),
        status: z.enum(dealStatuses),
        reason: z.string().min(3).max(500),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "finance");
    // IC-2 / K-8: a staff status change may only flag a deal; every money status comes from the provider or a dispute decision.
    if (!["under_review", "disputed"].includes(data.status))
      throw new Error("The status control cannot move money. Use the dispute decision, the cancellation review (Disputes › Cancellation reviews) or provider confirmation.");
    const { error } = await admin
      .from("deals")
      .update({
        status: data.status,
        ...(data.status === "released" ? { released_at: new Date().toISOString() } : {}),
        ...(data.status === "disputed" ? { disputed_reason: data.reason } : {}),
      })
      .eq("id", data.dealId);
    if (error) throw error;
    await admin.from("deal_events").insert({
      deal_id: data.dealId,
      actor_id: context.userId,
      title: `Insight support set the status to ${data.status.replace("_", " ")}`,
      note: data.reason,
    });
    const notify = await import("@/lib/notify.server");
    await notify.notifyDealParties(admin, data.dealId, {
      title: `Deal status changed to ${data.status.replace("_", " ")}`,
      body: data.reason,
      kind: "status",
    });
    return { ok: true };
  });

export const setFeeOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: { dealId: string; percent: number | null; flat: number | null; note: string | null }) =>
      z
        .object({
          dealId: z.string().uuid(),
          percent: z.number().min(0).max(20).nullable(),
          flat: z.number().min(0).nullable(),
          note: z.string().max(400).nullable(),
        })
        .parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = (await assertStaff(context, "finance")) as any;
    // F-12: a fee waiver needs a second, independent approver (maker-checker in finance_records). Removing an offer
    // restores the standard fee and applies at once.
    if (data.percent !== null || data.flat !== null) {
      const { data: deal, error: dealError } = await admin.from("deals").select("id, ref, currency, status").eq("id", data.dealId).maybeSingle();
      if (dealError) throw dealError;
      if (!deal) throw new Error("Deal not found.");
      const { proposeFeeOverride } = await import("@/lib/four-eyes-money.server");
      return proposeFeeOverride(admin, context.userId, deal, data);
    }
    const { error } = await admin
      .from("deals")
      .update({
        fee_override_percent: data.percent,
        fee_override_flat: data.flat,
        fee_override_note: data.note,
        fee_override_by: context.userId,
      })
      .eq("id", data.dealId);
    if (error) throw error;
    await admin.from("deal_events").insert({
      deal_id: data.dealId,
      actor_id: context.userId,
      title:
        data.percent === null && data.flat === null
          ? "Insight support removed the special fee offer"
          : "Insight support applied a special fee offer",
      note: data.note,
    });
    return { ok: true, pending: false };
  });

export const postStaffMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; body: string }) =>
    z.object({ dealId: z.string().uuid(), body: z.string().min(1).max(2000) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "support");
    const { error } = await admin.from("deal_messages").insert({
      deal_id: data.dealId,
      author_id: context.userId,
      author_name: "Insight support",
      author_kind: "staff",
      body: data.body,
    });
    if (error) throw error;
    const notify = await import("@/lib/notify.server");
    await notify.notifyDealParties(admin, data.dealId, {
      title: "New message from Insight support",
      body: data.body.slice(0, 200),
      kind: "message",
    });
    return { ok: true };
  });

export type RiskDeal = {
  id: string;
  ref: string;
  title: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
  buyer: string;
  seller: string;
  disputedReason: string | null;
  messages: string[];
  riskLevel: string | null;
  riskScore: number | null;
  riskSummary: string | null;
  riskCheckedAt: string | null;
};

/** Deals plus their conversation, for AI risk review in the console. */
export const listDealsForRisk = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<RiskDeal[]> => {
    const admin = await assertStaff(context);
    const dir = await buildDirectory(admin);
    const { data: deals, error } = await admin
      .from("deals")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(25);
    if (error) throw error;
    const ids = (deals ?? []).map((d: any) => d.id);
    const { data: messages } = ids.length
      ? await admin
          .from("deal_messages")
          .select("deal_id, author_name, body, created_at")
          .in("deal_id", ids)
          .order("created_at", { ascending: true })
      : { data: [] };

    return (deals ?? []).map((row: any) => {
      const who = (id: string | null) => (id ? dir.get(id) : undefined);
      return {
        id: row.id,
        ref: row.ref,
        title: row.title,
        amount: Number(row.amount),
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at,
        buyer: who(row.buyer_id)?.email ?? "not joined",
        seller: who(row.seller_id)?.email ?? "not joined",
        disputedReason: row.disputed_reason ?? null,
        messages: (messages ?? [])
          .filter((m: any) => m.deal_id === row.id)
          .slice(-20)
          .map((m: any) => `${m.author_name}: ${String(m.body).slice(0, 600)}`),
        riskLevel: row.risk_level ?? null,
        riskScore: row.risk_score === null ? null : Number(row.risk_score),
        riskSummary: row.risk_summary ?? null,
        riskCheckedAt: row.risk_checked_at ?? null,
      };
    });
  });

export const setDealRisk = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: { dealId: string; level: "low" | "medium" | "high"; score: number; summary: string }) =>
      z
        .object({
          dealId: z.string().uuid(),
          level: z.enum(["low", "medium", "high"]),
          score: z.number().min(0).max(100),
          summary: z.string().max(4000),
        })
        .parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = await assertStaff(context, "support");
    const { error } = await admin
      .from("deals")
      .update({
        risk_level: data.level,
        risk_score: Math.round(data.score),
        risk_summary: data.summary,
        risk_checked_at: new Date().toISOString(),
      })
      .eq("id", data.dealId);
    if (error) throw error;
    await admin.from("deal_events").insert({
      deal_id: data.dealId,
      actor_id: context.userId,
      title: `Insight flagged this deal as ${data.level} risk`,
      note: null,
    });
    return { ok: true };
  });

export const getPlatformSummary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertStaff(context);
    const [users, kyc, dealsRes, disputesRes] = await Promise.all([
      admin.from("profiles").select("id", { count: "exact", head: true }),
      admin.from("profiles").select("id", { count: "exact", head: true }).eq("verification_status", "pending"),
      admin
        .from("deals")
        .select("id, ref, title, amount, currency, status, created_at, released_at")
        .order("created_at", { ascending: false }),
      admin.from("disputes").select("id, deal_id, reason, status, created_at"),
    ]);
    const deals = (dealsRes.data ?? []) as any[];
    const disputes = (disputesRes.data ?? []) as any[];
    // Revenue from the ledger, per currency (never summed across currencies) plus a labelled SAR conversion.
    const { loadRevenueReport } = await import("@/lib/revenue-report.server");
    const revenue = await loadRevenueReport(admin);
    const released = deals.filter((d) => d.released_at);
    const releaseDays = released.map(
      (d) => (new Date(d.released_at).getTime() - new Date(d.created_at).getTime()) / 86_400_000,
    );
    const statusCounts: Record<string, number> = {};
    for (const d of deals) statusCounts[d.status] = (statusCounts[d.status] ?? 0) + 1;
    const refs = Object.fromEntries(deals.map((d) => [d.id, d.ref]));
    const sumByCurrency = (rows: any[]) => {
      const out: Record<string, number> = {};
      for (const d of rows) out[d.currency] = (out[d.currency] ?? 0) + Number(d.amount);
      return out;
    };
    return {
      userCount: users.count ?? 0,
      pendingKyc: kyc.count ?? 0,
      dealCount: deals.length,
      /** Deal values per deal currency (not summed across currencies). */
      dealVolumeByCurrency: sumByCurrency(deals),
      disputed: deals.filter((d) => d.status === "disputed").length,
      /** Insight fee revenue ex-VAT (ledger), VAT pass-through, provider FX spread (not Insight's) and funded volume. */
      revenue,
      /** SAR equivalents at the stored fx_rates (labelled conversions, not amounts received in SAR). */
      fundedVolumeSar: revenue.sar.fundedVolume,
      feeRevenueSar: revenue.sar.feeRevenue,
      heldFundsByCurrency: sumByCurrency(deals.filter((d) => ["held", "delivered", "under_review", "disputed"].includes(d.status))),
      releasedCount: deals.filter((d) => d.status === "released").length,
      avgReleaseDays: releaseDays.length ? releaseDays.reduce((a, b) => a + b, 0) / releaseDays.length : null,
      openDisputes: disputes.filter((d) => d.status !== "resolved").length,
      disputesUnderReview: disputes.filter((d) => d.status === "under_review").length,
      openDisputeList: disputes
        .filter((d) => d.status !== "resolved")
        .map((d) => ({ id: d.id as string, ref: refs[d.deal_id] ?? "", reason: d.reason as string, createdAt: d.created_at as string })),
      monthly: revenue.monthly.slice(0, 12),
      statusCounts,
      recentDeals: deals.slice(0, 15).map((d) => ({
        ref: d.ref as string,
        title: d.title as string,
        amount: Number(d.amount),
        currency: d.currency as string,
        status: d.status as string,
      })),
    };
  });

async function emailMap(db: any) {
  const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
  const map: Record<string, string> = {};
  for (const u of data?.users ?? []) map[u.id] = u.email ?? u.id;
  return map;
}

export const listAuditLog = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await assertStaff(context);
    const [{ staffLevelFor }, { canReadAml, isAmlAuditRow }] = await Promise.all([import("@/lib/staff-auth.server"), import("@/lib/aml/access")]);
    const amlAccess = canReadAml(await staffLevelFor(context));
    let query = db
      .from("audit_logs")
      .select("id,user_id,action,entity,entity_id,old_value,new_value,created_at")
      .order("created_at", { ascending: false })
      .limit(500);
    // Staff without AML access (support level) never see AML history rows (tables or AML_* actions).
    if (!amlAccess) query = query.not("entity", "in", "(aml_cases,aml_screenings,aml_alerts,aml_case_notes,aml_case_files,aml_list_entries,aml_list_uploads,party_risk_ratings)").not("action", "like", "AML\\_%");
    const { data, error } = await query;
    if (error) throw error;
    const emails = await emailMap(db);
    return (data ?? []).filter((r: any) => amlAccess || !isAmlAuditRow(r)).map((r: any) => ({
      id: r.id as string,
      actor: r.user_id ? (emails[r.user_id] ?? r.user_id) : "System",
      action: r.action as string,
      entity: r.entity as string,
      entityId: (r.entity_id as string | null) ?? "",
      change: JSON.stringify(r.new_value ?? r.old_value ?? {}),
      createdAt: r.created_at as string,
    }));
  });

export const getReportData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await assertStaff(context);
    const { data: deals, error: e1 } = await db.from("deals").select("ref,title,amount,currency,status,buyer_id,seller_id,created_at,released_at").order("created_at", { ascending: false });
    if (e1) throw e1;
    const emails = await emailMap(db);
    const { loadRevenueReport } = await import("@/lib/revenue-report.server");
    const revenue = await loadRevenueReport(db);
    return {
      deals: (deals ?? []).map((d: any) => ({
        ref: d.ref, title: d.title, amount: Number(d.amount), currency: d.currency, status: d.status,
        buyer: d.buyer_id ? (emails[d.buyer_id] ?? "") : "", seller: d.seller_id ? (emails[d.seller_id] ?? "") : "",
        createdAt: d.created_at, releasedAt: d.released_at ?? "",
      })),
      /** Per month and currency; see revenue-report.ts for what each figure is (and is not). */
      revenue,
    };
  });
