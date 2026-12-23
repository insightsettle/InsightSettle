/**
 * Customer risk rating (staff only): low / medium / high from KYC status, country, PEP flag, deal sizes and alerts.
 * It sets how often a party is rescreened and when staff are prompted for enhanced due diligence (EDD).
 * Never shown to customers; never a decision on its own.
 */
import type { AmlRules } from "./rules";

export type RiskLevel = "low" | "medium" | "high";
export type RatingInput = {
  kycStatus: string | null;            // profiles.verification_status
  businessStatus?: string | null;      // business_profiles.verification_status when a business
  highRiskCountry: boolean;            // party country/nationality on a high-risk list
  pep: boolean;                        // potential or confirmed PEP match
  confirmedMatch: boolean;             // a confirmed screening match (sanctions/watchlist/PEP)
  openPotentialMatch: boolean;         // a screening match waiting for review
  maxDealSar: number;                  // largest deal (SAR equivalent) in the last 12 months
  openAlerts: number;                  // open monitoring alerts
  highAlerts: number;                  // open alerts of high severity
};
export type Rating = { level: RiskLevel; score: number; factors: string[]; eddRequired: boolean; rescreenDays: number };

export function rateParty(i: RatingInput, rules: Pick<AmlRules, "rescreenDays" | "largeDealSar">): Rating {
  const factors: string[] = [];
  let score = 0;
  const add = (n: number, f: string) => { score += n; factors.push(f); };
  if (i.kycStatus !== "verified") add(15, "identity_not_verified");
  if (i.businessStatus != null && i.businessStatus !== "verified") add(10, "business_not_verified");
  if (i.highRiskCountry) add(35, "high_risk_country");
  if (i.pep) add(35, "pep");
  if (i.openPotentialMatch) add(25, "screening_match_under_review");
  if (i.maxDealSar >= rules.largeDealSar) add(15, "large_deals");
  else if (i.maxDealSar >= rules.largeDealSar / 3) add(5, "medium_deals");
  if (i.highAlerts > 0) add(20, "high_severity_alerts");
  if (i.openAlerts >= 3) add(15, "several_open_alerts");
  else if (i.openAlerts > 0) add(5, "open_alerts");
  score = Math.min(100, score);
  // A confirmed match, PEP or high-risk country always rates high (enhanced due diligence).
  const level: RiskLevel = i.confirmedMatch || i.pep || i.highRiskCountry || score >= 50 ? "high" : score >= 20 ? "medium" : "low";
  if (i.confirmedMatch) factors.unshift("confirmed_screening_match");
  return { level, score: i.confirmedMatch ? 100 : score, factors, eddRequired: level === "high", rescreenDays: rules.rescreenDays[level] };
}

export const RISK_FACTOR_LABELS: Record<string, readonly [string, string]> = {
  identity_not_verified: ["Identity not verified", "الهوية غير موثّقة"],
  business_not_verified: ["Business not verified", "المنشأة غير موثّقة"],
  high_risk_country: ["High-risk country", "دولة عالية المخاطر"],
  pep: ["Politically exposed person (PEP) flag", "مؤشر شخص معرّض سياسيًا"],
  screening_match_under_review: ["Screening match under review", "تطابق فحص قيد المراجعة"],
  confirmed_screening_match: ["Confirmed screening match", "تطابق فحص مؤكد"],
  large_deals: ["Large deals", "صفقات كبيرة"],
  medium_deals: ["Medium-size deals", "صفقات متوسطة"],
  high_severity_alerts: ["High-severity alerts", "تنبيهات عالية الخطورة"],
  several_open_alerts: ["Several open alerts", "عدة تنبيهات مفتوحة"],
  open_alerts: ["Open alerts", "تنبيهات مفتوحة"],
};
