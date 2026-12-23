/**
 * Test-only in-memory stand-in for the Supabase Data API (the subset used by aml.server.ts): select with eq/neq/in/gte/
 * is/or(ignored)/order/limit/range, maybeSingle/single, insert/upsert/update with .select(), and rpc handlers.
 * Missing tables answer like PostgREST does for an unapplied migration (code PGRST205).
 */
type Row = Record<string, any>;
type Filter = (r: Row) => boolean;

export function fakeDataApi(tables: Record<string, Row[]>, rpc: Record<string, (args: any, t: Record<string, Row[]>) => any> = {}) {
  const missing = (table: string) => ({ data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` } });
  function from(table: string) {
    const filters: Filter[] = [];
    let op: "select" | "insert" | "upsert" | "update" = "select";
    let payload: Row[] = [];
    let patch: Row = {};
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    let limit = Infinity, offset = 0, single: "one" | "maybe" | null = null, head = false;
    const run = () => {
      const rows = tables[table];
      if (!rows) return missing(table);
      if (op === "insert" || op === "upsert") {
        const out: Row[] = [];
        for (const p of payload) {
          const key = upsertOpts.onConflict;
          const existing = key ? rows.find((r) => r[key] === p[key]) : undefined;
          if (existing) { if (op === "upsert" && !upsertOpts.ignoreDuplicates) Object.assign(existing, p); if (op === "insert") return { data: null, error: { code: "23505", message: "duplicate" } }; continue; }
          const row = { id: p["id"] ?? crypto.randomUUID(), created_at: new Date().toISOString(), ...p };
          rows.push(row); out.push(row);
        }
        return { data: single ? out[0] ?? null : out, error: null };
      }
      let found = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") { for (const r of found) Object.assign(r, patch); return { data: found, error: null }; }
      found = found.slice(offset, offset + limit);
      if (head) return { data: null, count: found.length, error: null };
      if (single) return found.length > 1 && single === "one" ? { data: null, error: { message: "multiple rows" } } : { data: found[0] ?? null, error: single === "one" && !found[0] ? { message: "no rows" } : null };
      return { data: found, error: null };
    };
    const q: any = {
      select: (_c?: string, o?: { head?: boolean }) => { if (o?.head) head = true; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      gte: (c: string, v: string) => { filters.push((r) => String(r[c]) >= v); return q; },
      lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return q; },
      lte: (c: string, v: string) => { filters.push((r) => r[c] != null && String(r[c]) <= v); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      or: () => q, order: () => q,
      limit: (n: number) => { limit = n; return q; },
      range: (a: number, b: number) => { offset = a; limit = b - a + 1; return q; },
      insert: (p: Row | Row[]) => { op = "insert"; payload = Array.isArray(p) ? p : [p]; return q; },
      upsert: (p: Row | Row[], o: typeof upsertOpts = {}) => { op = "upsert"; payload = Array.isArray(p) ? p : [p]; upsertOpts = o; return q; },
      update: (p: Row) => { op = "update"; patch = p; return q; },
      maybeSingle: async () => { single = "maybe"; return run(); },
      single: async () => { single = "one"; return run(); },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  }
  return {
    from,
    rpc: async (name: string, args: any) => {
      const h = rpc[name];
      if (!h) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
      try { return { data: await h(args, tables), error: null }; } catch (e) { return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }; }
    },
    tables,
  };
}

/** The AML tables (empty) and the case-opening function as in migration 0051. */
export function amlTables(extra: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    platform_settings: [{ id: true, aml_rules: {}, record_retention_years: 10, customer_mfa_release_threshold_sar: null }],
    aml_list_entries: [], aml_screenings: [], aml_cases: [], aml_alerts: [], aml_case_notes: [], party_risk_ratings: [],
    profiles: [], business_profiles: [], payout_accounts: [], deals: [], deal_transactions: [], deal_payout_splits: [], fx_rates: [{ code: "SAR", provider_rate: 1 }], ...extra,
  };
  const rpc = {
    aml_open_screening_case: (a: { _subject: string; _screening: string; _title: string }, t: Record<string, Row[]>) => {
      let c = t["aml_cases"]!.find((x) => x["subject_user_id"] === a._subject && x["origin"] === "screening" && x["status"] !== "closed");
      if (!c) { c = { id: crypto.randomUUID(), ref: `AML-${t["aml_cases"]!.length + 1}`, subject_user_id: a._subject, origin: "screening", status: "open", holds_money: true, title: a._title, decision: null }; t["aml_cases"]!.push(c); }
      else c["holds_money"] = true;
      const s = t["aml_screenings"]!.find((x) => x["id"] === a._screening); if (s) s["case_id"] = c["id"];
      return c["id"];
    },
    aml_install_state: (_a: unknown, t: Record<string, Row[]>) => {
      const n = ["aml_list_entries", "aml_screenings", "aml_cases", "aml_alerts", "aml_case_notes", "party_risk_ratings"].filter((x) => x in t).length;
      return n === 6 ? "all" : n === 0 ? "none" : "partial";
    },
    aml_parties_due: (a: { _limit: number }, t: Record<string, Row[]>) =>
      t["profiles"]!.filter((p) => p["full_name"] && !t["party_risk_ratings"]!.some((r) => r["user_id"] === p["id"] && r["next_rescreen_at"] > new Date().toISOString())).slice(0, a._limit).map((p) => ({ user_id: p["id"] })),
  };
  return fakeDataApi(tables, rpc);
}
