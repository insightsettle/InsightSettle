/**
 * Neutral labels for a sandbox card payment that the server verified at the connected card provider.
 * Browser-safe. Never contains the provider's name (D-68) and never says "simulated", because the card payment
 * really went through the provider's test mode. Simulated deals keep their existing SIM- labels.
 */
export const TEST_CARD_REF_PREFIX = "CARD-TEST-";

export const isTestCardRef = (ref: string | null | undefined) => typeof ref === "string" && ref.startsWith(TEST_CARD_REF_PREFIX);

/**
 * The staff finance view labels every succeeded funding `captured_simulated`. For a verified test card payment the
 * label is `captured_test_mode` instead. Display mapping only; the stored transaction is unchanged.
 */
export function neutralOperationalStatus<T extends { operational_status: string; provider_ref: string | null }>(row: T): T {
  return row.operational_status === "captured_simulated" && isTestCardRef(row.provider_ref) ? { ...row, operational_status: "captured_test_mode" } : row;
}
