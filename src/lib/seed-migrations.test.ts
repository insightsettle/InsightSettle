import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { VAT_RATES } from "@/lib/fees";
import { auctionSettingsSchema } from "@/lib/auction-fees";

/** Runs the real seed migrations 0044 and 0045 on isolated PostgreSQL-compatible databases. */
const sql = (f: string) => readFileSync(new URL(`../../drizzle/migrations/${f}`, import.meta.url), "utf8");

async function freshDb() {
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  // Table shapes as created by 0002 (vat_rates) and 0018 (auction_fee_settings); a fresh database has no profiles.
  await db.exec(`CREATE TABLE public.vat_rates (country_code text PRIMARY KEY, rate numeric NOT NULL, provisional boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now());`);
  await db.exec(readFileSync(new URL("../../drizzle/migrations/0018_staff_control_centre.sql", import.meta.url), "utf8").split("\n")[0]!);
  await db.exec(`CREATE TABLE public.profiles (id uuid PRIMARY KEY);`);
  await db.exec(`INSERT INTO public.auction_fee_settings(id) SELECT true FROM public.profiles LIMIT 1;`); // 0018's seed: no row
  await db.exec(sql("0025_vat_outside_gulf.sql"));
  return db;
}

describe("0044_seed_vat_rates", () => {
  it("seeds exactly the code's VAT_RATES on a fresh database", async () => {
    const db = await freshDb();
    await db.exec(sql("0044_seed_vat_rates.sql"));
    const rows = (await db.query<{ country_code: string; rate: string }>("SELECT country_code, rate::text FROM vat_rates ORDER BY 1")).rows;
    expect(Object.fromEntries(rows.map((r) => [r.country_code, Number(r.rate)]))).toEqual(VAT_RATES);
    await db.close();
  }, 30_000);

  it("never changes an existing row and is idempotent", async () => {
    const db = await freshDb();
    await db.exec("INSERT INTO vat_rates(country_code, rate, provisional, updated_at) VALUES ('BH', 0.123, false, '2026-11-01T00:00:00Z')");
    await db.exec(sql("0044_seed_vat_rates.sql"));
    await db.exec(sql("0044_seed_vat_rates.sql"));
    const bh = (await db.query<{ rate: string; provisional: boolean; updated_at: Date }>("SELECT rate::text, provisional, updated_at FROM vat_rates WHERE country_code='BH'")).rows[0]!;
    expect(bh).toEqual({ rate: "0.123", provisional: false, updated_at: new Date("2026-11-01T00:00:00Z") });
    expect((await db.query("SELECT 1 FROM vat_rates")).rows).toHaveLength(7);
    await db.close();
  }, 30_000);
});

describe("0045_seed_auction_fee_settings", () => {
  it("inserts the default row without needing a profile, valid for the pricing schema", async () => {
    const db = await freshDb();
    expect((await db.query("SELECT 1 FROM auction_fee_settings")).rows).toHaveLength(0);
    await db.exec(sql("0045_seed_auction_fee_settings.sql"));
    const row = (await db.query<any>("SELECT mode, percent::float8 percent, min_usd::float8 min_usd, max_usd::float8 max_usd, fixed_usd::float8 fixed_usd, default_commission::float8 default_commission, max_commission::float8 max_commission FROM auction_fee_settings")).rows;
    expect(row).toEqual([{ mode: "percentage", percent: 3, min_usd: 39.893617, max_usd: 3989.361702, fixed_usd: 0, default_commission: 15, max_commission: 100 }]);
    expect(auctionSettingsSchema.safeParse(row[0]).success).toBe(true);
    await db.close();
  }, 30_000);

  it("matches what 0018 + 0039 produce on a database that had a profile", async () => {
    const db = await freshDb();
    await db.exec("INSERT INTO auction_fee_settings(id) VALUES (true)");
    await db.exec(sql("0039_auction_three_percent_d71.sql"));
    const viaHistory = (await db.query<any>("SELECT mode, percent::text, min_usd::text, max_usd::text, fixed_usd::text, default_commission::text, max_commission::text FROM auction_fee_settings")).rows[0];
    await db.exec("DELETE FROM auction_fee_settings");
    await db.exec(sql("0045_seed_auction_fee_settings.sql"));
    const viaSeed = (await db.query<any>("SELECT mode, percent::text, min_usd::text, max_usd::text, fixed_usd::text, default_commission::text, max_commission::text FROM auction_fee_settings")).rows[0];
    expect(viaSeed).toEqual(viaHistory);
    await db.close();
  }, 30_000);

  it("never changes an existing row and is idempotent", async () => {
    const db = await freshDb();
    await db.exec("INSERT INTO auction_fee_settings(id, mode, percent, default_commission) VALUES (true, 'fixed', 0, 7)");
    await db.exec(sql("0045_seed_auction_fee_settings.sql"));
    await db.exec(sql("0045_seed_auction_fee_settings.sql"));
    const rows = (await db.query<any>("SELECT mode, default_commission::float8 c FROM auction_fee_settings")).rows;
    expect(rows).toEqual([{ mode: "fixed", c: 7 }]);
    await db.close();
  }, 30_000);
});
