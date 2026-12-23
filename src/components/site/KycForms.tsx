import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { gccCountries } from "@/lib/deals";
import { requestReverification } from "@/lib/kyc.functions";
import { countryName, countryOptions } from "@/lib/countries";
import { useLocale } from "@/lib/locale";

const db = supabase as any;
const sel = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

import { COUNTRY_CURRENCY, isValidGccIban } from "@/lib/fees";

/** GCC IBAN: country length + mod-97 (shared rule). */
export const validIban = isValidGccIban;

function useUid() {
  const [uid, setUid] = useState<string | null>(null);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setUid(data.user?.id ?? null));
  }, []);
  return uid;
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

export function PersonalDetailsCard() {
  const uid = useUid();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["kyc-profile", uid],
    enabled: !!uid,
    queryFn: async () => (await db.from("profiles").select("*").eq("id", uid).maybeSingle()).data,
  });
  const [f, setF] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (q.data)
      setF({
        full_name: q.data.full_name ?? "",
        phone: q.data.phone ?? "",
        nationality: q.data.nationality ?? "",
        nationality_code: q.data.nationality_code ?? (/^[A-Za-z]{2}$/.test(String(q.data.nationality ?? "").trim()) ? String(q.data.nationality).trim().toUpperCase() : ""),
        date_of_birth: q.data.date_of_birth ?? "",
        id_type: q.data.id_type ?? "national_id",
        id_number: q.data.id_number ?? "",
        address: q.data.address ?? "",
        country: q.data.country ?? "SA",
      });
  }, [q.data]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  // F-04: verified identity details are locked; changing them starts a re-verification.
  const verified = q.data?.verification_status === "verified";
  const [reason, setReason] = useState("");
  const accountType = q.data?.account_type === "business" ? "Business (verified by Insight)" : "Individual";

  return (
    <Card className="mt-4">
      <CardContent className="p-6">
        <h2 className="font-bold">Personal details</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field id="fn" label="Full name (as on ID)"><Input id="fn" disabled={verified} value={f["full_name"] ?? ""} onChange={set("full_name")} /></Field>
          <Field id="ph" label="Mobile (+966…)"><Input id="ph" dir="ltr" value={f["phone"] ?? ""} onChange={set("phone")} /></Field>
          <Field id="nat" label="Nationality">
            {/* An ISO country code (screening compares it with list entries); residence is asked separately below. */}
            <select id="nat" className={sel} disabled={verified} value={f["nationality_code"] ?? ""} onChange={(e) => setF({ ...f, nationality_code: e.target.value, nationality: e.target.value ? countryName(e.target.value, "en") : "" })}>
              <option value="">{locale === "ar" ? "اختر الجنسية" : "Choose nationality"}</option>
              {countryOptions(locale).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field id="dob" label="Date of birth"><Input id="dob" type="date" disabled={verified} value={f["date_of_birth"] ?? ""} onChange={set("date_of_birth")} /></Field>
          <Field id="idt" label="ID type">
            <select id="idt" className={sel} disabled={verified} value={f["id_type"] ?? "national_id"} onChange={set("id_type")}>
              <option value="national_id">National ID</option>
              <option value="iqama">Iqama (residence)</option>
              <option value="passport">Passport</option>
              <option value="gcc_id">GCC ID</option>
            </select>
          </Field>
          <Field id="idn" label="ID number"><Input id="idn" dir="ltr" disabled={verified} value={f["id_number"] ?? ""} onChange={set("id_number")} /></Field>
          <Field id="ctry" label="Country of residence">
            <select id="ctry" className={sel} disabled={verified} value={f["country"] ?? "SA"} onChange={set("country")}>
              {gccCountries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field id="acct" label="Account type">
            <Input id="acct" value={accountType} readOnly disabled />
            <p className="text-xs text-muted-foreground">Set by Insight when your business details are verified.</p>
          </Field>
          <div className="sm:col-span-2">
            <Field id="addr" label="Address"><Input id="addr" disabled={verified} value={f["address"] ?? ""} onChange={set("address")} /></Field>
          </div>
        </div>
        <Button
          className="mt-4"
          onClick={async () => {
            const phoneOk = !f["phone"] || /^\+9(66|71|73|74|65|68)\d{7,9}$/.test((f["phone"] ?? "").replace(/\s+/g, ""));
            if (!phoneOk) return setMsg("Enter a GCC mobile number starting with +966, +971, +973, +974, +965 or +968.");
            // Identity fields are sent only while they can still change; the account type is never sent (server-only).
            const identity = ["full_name", "nationality", "nationality_code", "date_of_birth", "id_type", "id_number", "address", "country"];
            const patch = verified ? { phone: f["phone"] } : { ...f, date_of_birth: f["date_of_birth"] || null, nationality_code: f["nationality_code"] || null };
            if (verified) identity.forEach((k) => delete (patch as Record<string, unknown>)[k]);
            const { error } = await db.from("profiles").update(patch).eq("id", uid);
            setMsg(error ? error.message : "Saved.");
            qc.invalidateQueries({ queryKey: ["kyc-profile"] });
            qc.invalidateQueries({ queryKey: ["account-steps"] });
          }}
        >
          Save details
        </Button>
        {msg && <p className="mt-2 text-sm text-muted-foreground">{msg}</p>}
        {verified && (
          <div className="mt-4 rounded-md border border-input p-4">
            <p className="text-sm font-semibold">Your identity is verified</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Name, ID, date of birth, nationality, country and address are locked. To change them, ask for re-verification:
              your status returns to pending until the Insight team checks the new details.
            </p>
            <Input className="mt-3" aria-label="Reason for the change" placeholder="What needs to change, and why" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button
              className="mt-2"
              variant="outline"
              disabled={reason.trim().length < 5}
              onClick={async () => {
                try {
                  await requestReverification({ data: { reason } });
                  setMsg("Re-verification requested. You can now update your details and upload a new document.");
                  setReason("");
                } catch (e) {
                  setMsg(e instanceof Error ? e.message : "The request could not be sent.");
                }
                qc.invalidateQueries({ queryKey: ["kyc-profile"] });
                qc.invalidateQueries({ queryKey: ["account-steps"] });
              }}
            >
              Request re-verification
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function BusinessDetailsCard() {
  const uid = useUid();
  const q = useQuery({
    queryKey: ["business-profile", uid],
    enabled: !!uid,
    queryFn: async () => (await db.from("business_profiles").select("*").eq("user_id", uid).maybeSingle()).data,
  });
  const [f, setF] = useState({ legal_name: "", registration_number: "", country: "SA", tax_number: "", authorized_person: "" });
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setF({ legal_name: q.data.legal_name, registration_number: q.data.registration_number, country: q.data.country, tax_number: q.data.tax_number ?? "", authorized_person: q.data.authorized_person ?? "" });
  }, [q.data]);
  return (
    <Card className="mt-4">
      <CardContent className="p-6">
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Business details (companies only)</h2>
          {q.data && <span className="text-xs text-muted-foreground">{q.data.verification_status}</span>}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field id="ln" label="Company legal name"><Input id="ln" value={f.legal_name} onChange={(e) => setF({ ...f, legal_name: e.target.value })} /></Field>
          <Field id="cr" label="Commercial registration (CR) number"><Input id="cr" dir="ltr" value={f.registration_number} onChange={(e) => setF({ ...f, registration_number: e.target.value })} /></Field>
          <Field id="bc" label="Country">
            <select id="bc" className={sel} value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
              {gccCountries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field id="vat" label="VAT / tax number"><Input id="vat" dir="ltr" value={f.tax_number} onChange={(e) => setF({ ...f, tax_number: e.target.value })} /></Field>
          <Field id="ap" label="Authorised person"><Input id="ap" value={f.authorized_person} onChange={(e) => setF({ ...f, authorized_person: e.target.value })} /></Field>
        </div>
        <Button
          className="mt-4"
          variant="outline"
          disabled={!f.legal_name || !f.registration_number}
          onClick={async () => {
            if (f.country === "SA" && f.tax_number && !/^3\d{13}3$/.test(f.tax_number)) return setMsg("A Saudi VAT number has 15 digits and starts and ends with 3.");
            const { error } = await db.from("business_profiles").upsert({ user_id: uid, ...f }, { onConflict: "user_id" });
            setMsg(error ? error.message : "Saved — the Insight team will verify it.");
          }}
        >
          Save business details
        </Button>
        {msg && <p className="mt-2 text-sm text-muted-foreground">{msg}</p>}
      </CardContent>
    </Card>
  );
}

export function PayoutAccountCard() {
  const qc = useQueryClient();
  const uid = useUid();
  const q = useQuery({
    queryKey: ["payout-account", uid],
    enabled: !!uid,
    queryFn: async () => (await db.from("payout_accounts").select("*").eq("user_id", uid).maybeSingle()).data,
  });
  const [f, setF] = useState({ account_name: "", bank_name: "", iban: "", country: "BH", currency: "BHD" });
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setF({ account_name: q.data.account_name, bank_name: q.data.bank_name, iban: q.data.iban, country: q.data.country, currency: q.data.currency ?? COUNTRY_CURRENCY[q.data.country] ?? "SAR" });
  }, [q.data]);
  return (
    <Card className="mt-4">
      <CardContent className="p-6">
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Settlement bank account</h2>
          {q.data && <span className="text-xs text-muted-foreground">{q.data.verified ? "Verified" : "Awaiting verification"}</span>}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">Where your released funds are paid. The account name must match your verified identity.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field id="an" label="Account holder name"><Input id="an" value={f.account_name} onChange={(e) => setF({ ...f, account_name: e.target.value })} /></Field>
          <Field id="bn" label="Bank name"><Input id="bn" value={f.bank_name} onChange={(e) => setF({ ...f, bank_name: e.target.value })} /></Field>
          <Field id="iban" label="IBAN"><Input id="iban" dir="ltr" value={f.iban} onChange={(e) => setF({ ...f, iban: e.target.value.toUpperCase() })} placeholder="SA03 8000 0000 6080 1016 7519" /></Field>
          <Field id="pc" label="Bank country">
            <select id="pc" className={sel} value={f.country} onChange={(e) => setF({ ...f, country: e.target.value, currency: COUNTRY_CURRENCY[e.target.value] ?? f.currency })}>
              {gccCountries.filter((c) => c.code !== "OTHER").map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field id="pcur" label="Payout currency">
            <select id="pcur" className={sel} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>
              {["BHD", "SAR", "AED", "QAR", "KWD", "OMR", "USD"].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <Button
          className="mt-4"
          variant="outline"
          onClick={async () => {
            const iban = f.iban.replace(/\s+/g, "");
            if (!validIban(iban)) return setMsg("This IBAN is not valid. Check the country code, length and digits.");
            if (iban.slice(0, 2) !== f.country) return setMsg("The IBAN country does not match the bank country.");
            const { error } = await db.from("payout_accounts").upsert({ user_id: uid, ...f, iban, verified: false }, { onConflict: "user_id" });
            setMsg(error ? error.message : "Saved — Insight verifies the account before the first payout.");
            qc.invalidateQueries({ queryKey: ["payout-account"] });
            qc.invalidateQueries({ queryKey: ["account-steps"] });
          }}
        >
          Save bank account
        </Button>
        {msg && <p className="mt-2 text-sm text-muted-foreground">{msg}</p>}
      </CardContent>
    </Card>
  );
}
