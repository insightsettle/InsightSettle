import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isMissingFunction, writeStaffLevel } from "./staff-level.server";

const ADMIN = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002", DEMO = "00000000-0000-4000-8000-000000000003";

/** Runs the real migration 0042 on an isolated PostgreSQL-compatible database with the hosted user_roles setup. */
describe("migration 0042: user_roles is server-only and level changes are atomic", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TYPE public.app_role AS ENUM ('admin','staff','support','finance','compliance','super_admin');
      CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, role public.app_role NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (user_id, role));
      ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
      GRANT ALL ON public.user_roles TO anon, authenticated, service_role;
      CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role=_role) $$;
      CREATE POLICY user_roles_insert_staff ON public.user_roles FOR INSERT TO authenticated WITH CHECK (true);
      CREATE POLICY user_roles_delete_staff ON public.user_roles FOR DELETE TO authenticated USING (true);
      CREATE POLICY "Users can read own roles" ON public.user_roles FOR SELECT TO authenticated USING (true);
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text);
      CREATE TABLE public.audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, action text, entity text, entity_id text, old_value jsonb, new_value jsonb, created_at timestamptz DEFAULT now());
      CREATE FUNCTION public.staff_control_audit(_actor uuid,_action text,_entity text,_id text,_old jsonb,_new jsonb,_reason text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
        IF _reason = 'fail the audit' THEN RAISE EXCEPTION 'audit failed'; END IF;
        INSERT INTO public.audit_logs(user_id,action,entity,entity_id,old_value,new_value) VALUES(_actor,_action,_entity,_id,_old,_new||jsonb_build_object('reason',_reason)); END $$;
      INSERT INTO public.user_roles(user_id, role) VALUES ('${ADMIN}','admin'),('${ADMIN}','staff');
    `);
    await db.exec(readFileSync(new URL("../../drizzle/migrations/0042_user_roles_server_only.sql", import.meta.url), "utf8"));
  });
  afterAll(async () => { await db.close(); });
  const roles = async (u: string) => (await db.query<{ role: string }>("SELECT role::text FROM public.user_roles WHERE user_id=$1 ORDER BY role::text", [u])).rows.map((r) => r.role);
  const set = (actor: string, target: string, level: string, reason = "Fictional level change") => db.query("SELECT public.staff_set_level($1,$2,$3,$4)", [actor, target, level, reason]);

  it("browsers (anon, authenticated) can no longer insert, update, delete or truncate user_roles; reading stays", async () => {
    const r = await db.query<Record<string, boolean>>(`SELECT
      has_table_privilege('authenticated','public.user_roles','INSERT') AS ai, has_table_privilege('authenticated','public.user_roles','UPDATE') AS au,
      has_table_privilege('authenticated','public.user_roles','DELETE') AS ad, has_table_privilege('authenticated','public.user_roles','TRUNCATE') AS at,
      has_table_privilege('anon','public.user_roles','INSERT') AS ni, has_table_privilege('anon','public.user_roles','SELECT') AS ns,
      has_table_privilege('authenticated','public.user_roles','SELECT') AS asel, has_table_privilege('service_role','public.user_roles','INSERT') AS si`);
    expect(r.rows[0]).toEqual({ ai: false, au: false, ad: false, at: false, ni: false, ns: false, asel: true, si: true });
    const policies = (await db.query<{ policyname: string }>("SELECT policyname FROM pg_policies WHERE tablename='user_roles' ORDER BY 1")).rows.map((p) => p.policyname);
    expect(policies).toEqual(["Users can read own roles"]);
    const fn = await db.query<Record<string, boolean>>("SELECT has_function_privilege('authenticated','public.staff_set_level(uuid,uuid,text,text)','EXECUTE') AS a, has_function_privilege('service_role','public.staff_set_level(uuid,uuid,text,text)','EXECUTE') AS s");
    expect(fn.rows[0]).toEqual({ a: false, s: true });
  });
  it("writes the roles and the STAFF_LEVEL audit row together", async () => {
    await set(ADMIN, DEMO, "admin");
    expect(await roles(DEMO)).toEqual(["admin", "staff"]);
    const audit = await db.query<{ user_id: string; entity_id: string; old_value: any; new_value: any }>("SELECT user_id, entity_id, old_value, new_value FROM public.audit_logs WHERE action='STAFF_LEVEL'");
    expect(audit.rows).toMatchObject([{ user_id: ADMIN, entity_id: DEMO, old_value: { level: "none" }, new_value: { level: "admin" } }]);
    await set(ADMIN, DEMO, "viewer");
    expect(await roles(DEMO)).toEqual(["compliance", "staff"]);
  });
  it("if the audit row cannot be written, the role change is rolled back", async () => {
    await expect(set(ADMIN, OTHER, "admin", "fail the audit")).rejects.toThrow("audit failed");
    expect(await roles(OTHER)).toEqual([]);
  });
  it("refuses changing one's own level in any direction, and a no-op re-save of the same level", async () => {
    for (const level of ["viewer", "none", "admin"]) await expect(set(ADMIN, ADMIN, level)).rejects.toThrow("own staff level");
    await expect(set(ADMIN, DEMO, "viewer")).rejects.toThrow("already has that staff level");
    const before = (await db.query("SELECT count(*)::int AS n FROM public.audit_logs")).rows[0];
    await expect(set(ADMIN, OTHER, "none")).rejects.toThrow("already has that staff level");
    expect((await db.query("SELECT count(*)::int AS n FROM public.audit_logs")).rows[0]).toEqual(before);
    expect(await roles(ADMIN)).toEqual(["admin", "staff"]);
  });
  it("keeps the existing rules: admin only, reason required, last admin stays", async () => {
    await expect(set(DEMO, OTHER, "admin")).rejects.toThrow("Admin only");
    await expect(set(ADMIN, OTHER, "admin", "  ")).rejects.toThrow("reason");
    await set(ADMIN, OTHER, "admin");
    await set(OTHER, ADMIN, "operations");
    await expect(set(ADMIN, OTHER, "none")).rejects.toThrow("Admin only");
    await set(OTHER, ADMIN, "admin");
    await set(ADMIN, OTHER, "none");
    await expect(set(OTHER, ADMIN, "none")).rejects.toThrow("Admin only");
    expect(await roles(ADMIN)).toEqual(["admin", "staff"]);
  });
});

describe("writeStaffLevel (server)", () => {
  function fake(opts: { rpcMissing?: boolean; rpcError?: string; auditFails?: boolean; insertFailsOnce?: boolean }) {
    const log: string[] = [];
    let insertFails = !!opts.insertFailsOnce;
    const admin = {
      async rpc(name: string, args: any) {
        log.push(`rpc:${name}`);
        if (name === "staff_set_level") return opts.rpcMissing ? { error: { code: "PGRST202", message: "Could not find the function public.staff_set_level" } } : opts.rpcError ? { error: { code: "P0001", message: opts.rpcError } } : { error: null };
        if (name === "staff_control_audit") return opts.auditFails ? { error: { message: "Forbidden" } } : (log.push(`audit:${args._new.level}`), { error: null });
        return { error: null };
      },
      from(table: string) {
        const q: any = {
          delete() { log.push(`delete:${table}`); return q; }, eq() { return q; },
          in() { return Promise.resolve({ error: null }); },
          insert(rows: any[]) { log.push(`insert:${rows.map((r) => r.role).join("+")}`); if (insertFails) { insertFails = false; return Promise.resolve({ error: { message: "insert failed" } }); } return Promise.resolve({ error: null }); },
        };
        return q;
      },
    };
    return { admin, log };
  }
  const w = { actorId: ADMIN, userId: DEMO, level: "admin", reason: "Fictional", before: "viewer", currentRoles: ["staff", "compliance"] };
  it("uses the atomic database function when it exists", async () => {
    const f = fake({});
    await writeStaffLevel(f.admin, w);
    expect(f.log).toEqual(["rpc:staff_set_level"]);
  });
  it("surfaces the function's own refusals without writing anything else", async () => {
    const f = fake({ rpcError: "At least one admin must remain." });
    await expect(writeStaffLevel(f.admin, w)).rejects.toThrow("At least one admin must remain.");
    expect(f.log).toEqual(["rpc:staff_set_level"]);
  });
  it("before migration 0042: writes the audit row first, then the roles", async () => {
    const f = fake({ rpcMissing: true });
    await writeStaffLevel(f.admin, w);
    expect(f.log).toEqual(["rpc:staff_set_level", "rpc:staff_control_audit", "audit:admin", "delete:user_roles", "insert:admin+staff"]);
  });
  it("before migration 0042: no audit row means no role change", async () => {
    const f = fake({ rpcMissing: true, auditFails: true });
    await expect(writeStaffLevel(f.admin, w)).rejects.toThrow("Forbidden");
    expect(f.log.some((l) => l.startsWith("delete") || l.startsWith("insert"))).toBe(false);
  });
  it("before migration 0042: a failed role write restores the previous roles", async () => {
    const f = fake({ rpcMissing: true, insertFailsOnce: true });
    await expect(writeStaffLevel(f.admin, w)).rejects.toThrow("was not changed");
    expect(f.log.slice(-4)).toEqual(["delete:user_roles", "insert:admin+staff", "delete:user_roles", "insert:staff+compliance"]);
  });
  it("recognises a missing function", () => {
    expect(isMissingFunction({ code: "PGRST202" })).toBe(true); expect(isMissingFunction({ code: "42883" })).toBe(true);
    expect(isMissingFunction({ code: "P0001", message: "Admin only" })).toBe(false); expect(isMissingFunction(null)).toBe(false);
  });
});

describe("setStaffRole (server function)", () => {
  async function load(rows: { user_id: string; role: string }[]) {
    const { readFileSync } = await import("node:fs");
    const { transpileModule, ModuleKind } = await import("typescript");
    const levels = await import("./staff-levels");
    const writes: unknown[] = [];
    const admin = { from: () => { const q: any = { select: () => q, in: async () => ({ data: rows, error: null }) }; return q; } };
    const importDependency = async (name: string) => name.endsWith("staff-auth.server") ? { requireStaffAccess: async () => admin }
      : name.endsWith("staff-level.server") ? { writeStaffLevel: async (_a: unknown, w: unknown) => { writes.push(w); } } : {};
    const createServerFn = () => { const chain: any = { middleware: () => chain, inputValidator: () => chain, handler: (fn: unknown) => fn }; return chain; };
    const src = transpileModule(readFileSync(new URL("./admin.functions.ts", import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/(await |\[|, )import\(/g, "$1importDependency("), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
    const mod: any = {};
    new Function("exports", "createServerFn", "z", "requireSupabaseAuth", "importDependency", "levelFromRoles", "STAFF_LEVELS", "STAFF_ROLE_NAMES", src)(mod, createServerFn, {}, {}, importDependency, levels.levelFromRoles, levels.STAFF_LEVELS, levels.STAFF_ROLE_NAMES);
    const call = (actor: string, userId: string, level: string) => mod.setStaffRole({ data: { userId, level, reason: "Fictional" }, context: { userId: actor, supabase: {} } });
    return { call, writes };
  }
  const rows = [{ user_id: ADMIN, role: "admin" }, { user_id: ADMIN, role: "staff" }, { user_id: OTHER, role: "admin" }, { user_id: OTHER, role: "staff" }, { user_id: DEMO, role: "staff" }, { user_id: DEMO, role: "compliance" }];
  it("refuses changing one's own level in any direction", async () => {
    const { call, writes } = await load(rows);
    for (const level of ["admin", "viewer", "none"]) await expect(call(ADMIN, ADMIN, level)).rejects.toThrow("You cannot change your own staff level");
    expect(writes).toEqual([]);
  });
  it("refuses a no-op re-save of the same level", async () => {
    const { call, writes } = await load(rows);
    await expect(call(ADMIN, OTHER, "admin")).rejects.toThrow("already has that staff level");
    await expect(call(ADMIN, DEMO, "viewer")).rejects.toThrow("already has that staff level");
    await expect(call(ADMIN, "00000000-0000-4000-8000-000000000009", "none")).rejects.toThrow("already has that staff level");
    expect(writes).toEqual([]);
  });
  it("a real change still goes through the atomic writer", async () => {
    const { call, writes } = await load(rows);
    await expect(call(ADMIN, DEMO, "admin")).resolves.toEqual({ ok: true, level: "admin" });
    expect(writes).toMatchObject([{ actorId: ADMIN, userId: DEMO, level: "admin", before: "viewer", currentRoles: ["staff", "compliance"] }]);
  });
});
