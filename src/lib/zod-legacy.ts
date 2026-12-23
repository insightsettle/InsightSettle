/**
 * Keeps the API's 400 error format stable after the zod 3 -> 4 upgrade (QA L9): issues keep the { path, message } shape
 * and zod 4's default messages are mapped back to the zod 3 wording partners and the mobile app already handle.
 * Custom messages (set in a schema) pass through unchanged.
 */
type AnyIssue = {
  code?: string; path?: readonly PropertyKey[]; message?: string; expected?: string; origin?: string; format?: string;
  minimum?: number | bigint; maximum?: number | bigint; inclusive?: boolean; values?: readonly unknown[]; keys?: readonly string[];
};

const DEFAULT_V4 = /^(Too small:|Too big:|Invalid input|Invalid option:|Invalid (URL|UUID|email address|string|ISO datetime|date)|Unrecognized keys?:)/;
const FORMAT: Record<string, string> = { url: "Invalid url", uuid: "Invalid uuid", guid: "Invalid uuid", email: "Invalid email", datetime: "Invalid datetime", date: "Invalid date", regex: "Invalid" };

export function legacyZodMessage(i: AnyIssue): string {
  const msg = String(i.message ?? "Invalid input");
  if (!DEFAULT_V4.test(msg)) return msg;
  const n = (v: unknown) => String(v);
  switch (i.code) {
    case "invalid_type": {
      if (/received undefined$/.test(msg)) return "Required";
      const received = /received (\w+)$/.exec(msg)?.[1] ?? "unknown";
      if (i.expected === "int") return "Expected integer, received float";
      return `Expected ${i.expected ?? "value"}, received ${received}`;
    }
    case "too_small":
      if (i.origin === "string") return `String must contain at least ${n(i.minimum)} character(s)`;
      if (i.origin === "array" || i.origin === "set") return `Array must contain at least ${n(i.minimum)} element(s)`;
      return `Number must be greater than${i.inclusive ? " or equal to" : ""} ${n(i.minimum)}`;
    case "too_big":
      if (i.origin === "string") return `String must contain at most ${n(i.maximum)} character(s)`;
      if (i.origin === "array" || i.origin === "set") return `Array must contain at most ${n(i.maximum)} element(s)`;
      return `Number must be less than${i.inclusive ? " or equal to" : ""} ${n(i.maximum)}`;
    case "invalid_value":
      return (i.values?.length ?? 0) === 1 ? `Invalid literal value, expected ${JSON.stringify(i.values?.[0])}` : `Invalid enum value. Expected ${(i.values ?? []).map((v) => `'${n(v)}'`).join(" | ")}`;
    case "invalid_format":
      return FORMAT[String(i.format)] ?? "Invalid";
    case "unrecognized_keys":
      return `Unrecognized key(s) in object: ${(i.keys ?? []).map((k) => `'${k}'`).join(", ")}`;
    default:
      return msg;
  }
}

export function legacyIssues(issues: readonly AnyIssue[]): { path: string; message: string }[] {
  return issues.map((i) => ({ path: (i.path ?? []).map((p) => String(p)).join("."), message: legacyZodMessage(i) }));
}
