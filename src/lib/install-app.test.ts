import { describe, expect, it } from "vitest";

import {
  autoShowDecision,
  canUseStorage,
  isPaymentReturn,
  MAX_UNANSWERED_SHOWS,
  detectDevice,
  dismiss,
  emptyState,
  isExternalHttpLink,
  isStandalone,
  markShown,
  MAX_SNOOZES,
  readState,
  routeAllowsAutoPrompt,
  routeBlocksPrompt,
  showMenuEntry,
  snooze,
  SNOOZE_DAYS,
  storageKey,
  writeState,
  type AutoShowInput,
  type InstallPromptState,
} from "./install-app";

// Fictional but realistic user agents.
const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  ipadSafari: "Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
  ipadDesktopMode: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneFirefox: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
  iphoneEdge: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15",
  instagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 361.0.0.35.82 (iPhone14,5; iOS 18_2; ar_SA; ar; scale=3.00; 1170x2532; 674117118)",
  snapchat: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/13.20.0.39 (like Safari/8618.1.15.10.15, panda)",
  tiktok: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.5.0 JsSdk/2.0 NetType/WIFI ByteLocale/ar Region/SA",
  linkedin: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.30.1530",
  x: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.70",
  whatsappAndroid: "Mozilla/5.0 (Linux; Android 14; SM-S911B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36 WhatsApp/2.24.25.78",
  facebookIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.40.107;FBBV/662226488]",
  iosWebview: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  androidWebview: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidTablet: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  samsung: "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
  desktopChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
};

describe("device and browser detection", () => {
  it.each([
    ["iphoneSafari", "ios-safari", false],
    ["ipadSafari", "ios-safari", true],
    ["iphoneChrome", "ios-chrome", false],
    ["iphoneFirefox", "ios-other", false],
    ["iphoneEdge", "ios-other", false],
    ["androidChrome", "android-chrome", false],
    ["androidTablet", "android-chrome", true],
    ["samsung", "android-other", false],
    ["androidFirefox", "android-other", false],
  ] as const)("%s → %s", (key, variant, tablet) => {
    const device = detectDevice({ userAgent: UA[key] });
    expect(device.variant).toBe(variant);
    expect(device.mobile).toBe(true);
    expect(device.tablet).toBe(tablet);
  });

  it("treats an iPad asking for the desktop site (Macintosh + touch) as an iPad, and a real Mac as desktop", () => {
    const ipad = detectDevice({ userAgent: UA.ipadDesktopMode, platform: "MacIntel", maxTouchPoints: 5 });
    expect(ipad).toMatchObject({ variant: "ios-safari", mobile: true, tablet: true, ios: true });
    const mac = detectDevice({ userAgent: UA.macSafari, platform: "MacIntel", maxTouchPoints: 0 });
    expect(mac).toMatchObject({ variant: "desktop", mobile: false });
  });

  it("desktop browsers are never phones", () => {
    expect(detectDevice({ userAgent: UA.desktopChrome })).toMatchObject({ variant: "desktop", mobile: false });
    expect(detectDevice({ userAgent: "" })).toMatchObject({ variant: "desktop", mobile: false });
  });

  it.each([
    ["instagram", "Instagram"],
    ["snapchat", "Snapchat"],
    ["tiktok", "TikTok"],
    ["linkedin", "LinkedIn"],
    ["x", "X"],
    ["whatsappAndroid", "WhatsApp"],
    ["facebookIos", "Facebook"],
  ] as const)("in-app browser: %s", (key, name) => {
    expect(detectDevice({ userAgent: UA[key] })).toMatchObject({ variant: "in-app", inAppName: name, mobile: true });
  });

  it("unnamed webviews (iOS without Safari token, Android ; wv) are in-app browsers", () => {
    expect(detectDevice({ userAgent: UA.iosWebview })).toMatchObject({ variant: "in-app", inAppName: null });
    expect(detectDevice({ userAgent: UA.androidWebview })).toMatchObject({ variant: "in-app", inAppName: null });
  });
});

describe("already installed", () => {
  it("display-mode standalone, iOS navigator.standalone or a TWA referrer", () => {
    expect(isStandalone({ displayModeStandalone: true })).toBe(true);
    expect(isStandalone({ displayModeStandalone: false, navigatorStandalone: true })).toBe(true);
    expect(isStandalone({ displayModeStandalone: false, referrer: "android-app://com.example" })).toBe(true);
    expect(isStandalone({ displayModeStandalone: false, navigatorStandalone: false, referrer: "https://insightsettle.com/" })).toBe(false);
  });
});

describe("routes", () => {
  it("opens by itself only on the signed-in home", () => {
    expect(routeAllowsAutoPrompt("/dashboard")).toBe(true);
    for (const path of ["/deals/new", "/deals/abc", "/documents", "/invoices", "/dashboarding", "/"]) expect(routeAllowsAutoPrompt(path)).toBe(false);
  });

  it("never over the staff console, checkout/payment, KYC upload, auth/MFA or the welcome story", () => {
    for (const path of ["/console", "/console/finance", "/pay/DL-1", "/checkout", "/verification", "/auth", "/auth/reset", "/welcome", "/invite/tok", "/d/CODE"]) {
      expect(routeBlocksPrompt(path)).toBe(true);
      expect(routeAllowsAutoPrompt(path)).toBe(false);
    }
    expect(routeBlocksPrompt("/payments-info")).toBe(false);
    expect(routeBlocksPrompt("/dashboard")).toBe(false);
  });
});

/** In-memory storage; `broken` throws like Safari private mode or a full quota. */
function memoryStorage(broken = false) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => {
      if (broken) throw new Error("SecurityError");
      return data.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (broken) throw new Error("QuotaExceededError");
      data.set(key, value);
    },
    removeItem: (key: string) => {
      if (broken) throw new Error("SecurityError");
      data.delete(key);
    },
  };
}

describe("per-user state in localStorage", () => {
  it("is keyed per user id", () => {
    const storage = memoryStorage();
    writeState("user-a", dismiss(null), storage);
    expect(readState("user-a", storage)?.dismissed).toBe(true);
    expect(readState("user-b", storage)).toBeNull();
    expect([...storage.data.keys()]).toEqual([storageKey("user-a")]);
  });

  it("survives storage errors and corrupt values", () => {
    const broken = memoryStorage(true);
    expect(canUseStorage(broken)).toBe(false);
    expect(canUseStorage(null)).toBe(false);
    expect(canUseStorage(memoryStorage())).toBe(true);
    expect(readState("user-a", broken)).toBeNull();
    expect(writeState("user-a", emptyState(), broken)).toBe(false);
    const storage = memoryStorage();
    storage.data.set(storageKey("user-a"), "{not json");
    expect(readState("user-a", storage)).toEqual(emptyState());
    storage.data.set(storageKey("user-a"), JSON.stringify({ snoozeCount: "9", dismissed: "yes", snoozedUntil: -4 }));
    expect(readState("user-a", storage)).toEqual(emptyState());
    expect(readState("", storage)).toBeNull();
  });

  it("snooze adds 7 days and counts; dismiss is permanent; markShown counts impressions", () => {
    const now = Date.UTC(2026, 11, 23, 12);
    const snoozed = snooze(null, now);
    expect(snoozed.snoozeCount).toBe(1);
    expect(snoozed.snoozedUntil).toBe(now + SNOOZE_DAYS * 86_400_000);
    expect(markShown(markShown(null, now), now + 1)).toMatchObject({ shownCount: 2, lastShownAt: now + 1 });
    expect(dismiss(snoozed)).toMatchObject({ dismissed: true, snoozeCount: 1 });
  });
});

describe("show/hide decision", () => {
  const now = Date.UTC(2026, 11, 23, 12);
  const iphone = detectDevice({ userAgent: UA.iphoneSafari });
  const base: AutoShowInput = { device: iphone, standalone: false, userId: "user-a", isStaff: false, storageAvailable: true, pathname: "/dashboard", search: "", welcomePending: false, state: null, now };
  const decide = (overrides: Partial<AutoShowInput>) => autoShowDecision({ ...base, ...overrides });

  it("first sign-in on this phone (nothing stored) → show", () => {
    expect(decide({})).toEqual({ show: true, reason: "show-first-time" });
    expect(decide({ device: detectDevice({ userAgent: UA.androidChrome }) }).show).toBe(true);
    expect(decide({ device: detectDevice({ userAgent: UA.instagram }) }).show).toBe(true);
  });

  it("hidden on desktop, when installed, signed out, for staff and off the home page", () => {
    expect(decide({ device: detectDevice({ userAgent: UA.desktopChrome }) }).reason).toBe("desktop");
    expect(decide({ standalone: true }).reason).toBe("installed");
    expect(decide({ userId: null }).reason).toBe("signed-out");
    expect(decide({ userId: undefined }).reason).toBe("signed-out");
    expect(decide({ isStaff: true }).reason).toBe("staff");
    for (const pathname of ["/console", "/pay/DL-1", "/verification", "/auth", "/welcome", "/deals/new"]) expect(decide({ pathname }).reason).toBe("route");
  });

  it("waits while the first-sign-in welcome story is still due", () => {
    expect(decide({ welcomePending: true })).toEqual({ show: false, reason: "welcome-pending" });
  });

  it("never opens by itself when storage is blocked (it could not remember «تم»)", () => {
    expect(decide({ storageAvailable: false })).toEqual({ show: false, reason: "no-storage" });
  });

  it("«تم» / Don't show again is permanent", () => {
    expect(decide({ state: dismiss(markShown(null, now)) }).reason).toBe("dismissed");
    expect(decide({ state: dismiss(null), now: now + 365 * 86_400_000 }).reason).toBe("dismissed");
  });

  it("«لاحقاً» waits 7 days, at most 3 times", () => {
    let state: InstallPromptState = snooze(markShown(null, now), now);
    expect(decide({ state, now: now + 6 * 86_400_000 }).reason).toBe("snoozed");
    expect(decide({ state, now: now + 7 * 86_400_000 })).toEqual({ show: true, reason: "show-after-snooze" });
    state = snooze(state, now + 7 * 86_400_000);
    expect(decide({ state, now: now + 14 * 86_400_000 }).show).toBe(true);
    state = snooze(state, now + 14 * 86_400_000);
    expect(state.snoozeCount).toBe(MAX_SNOOZES);
    expect(decide({ state, now: now + 400 * 86_400_000 }).reason).toBe("snooze-limit");
  });

  it("shown but never answered (page closed) → shown again next time, at most 5 unanswered shows", () => {
    expect(decide({ state: markShown(null, now) })).toEqual({ show: true, reason: "show-unanswered" });
    let state: InstallPromptState | null = null;
    for (let i = 0; i < MAX_UNANSWERED_SHOWS - 1; i++) state = markShown(state, now + i);
    expect(decide({ state })).toEqual({ show: true, reason: "show-unanswered" });
    state = markShown(state, now + 10);
    expect(state.shownCount).toBe(5);
    expect(decide({ state, now: now + 400 * 86_400_000 })).toEqual({ show: false, reason: "unanswered-limit" });
  });

  it("answered shows (snoozes) do not count toward the unanswered cap", () => {
    // 4 shows: 2 answered with «لاحقاً», 2 unanswered → 2 unanswered, still shown once the snooze ends.
    let state = markShown(markShown(null, now), now);
    state = snooze(state, now);
    state = snooze(markShown(state, now), now);
    state = markShown(markShown(state, now), now);
    expect(decide({ state, now: now + 8 * 86_400_000 })).toEqual({ show: true, reason: "show-after-snooze" });
  });

  it("not over a landing from a payment redirect (?payment=…)", () => {
    expect(decide({ search: "?payment=unverified" })).toEqual({ show: false, reason: "payment-return" });
    expect(decide({ search: "?payment" }).reason).toBe("payment-return");
    expect(decide({ search: "?lang=ar" }).show).toBe(true);
    expect(isPaymentReturn("payment=unverified")).toBe(true);
    expect(isPaymentReturn("")).toBe(false);
  });

  it("the account-menu entry: phones and tablets only, hidden once installed", () => {
    expect(showMenuEntry(iphone, false)).toBe(true);
    expect(showMenuEntry(detectDevice({ userAgent: UA.ipadDesktopMode, maxTouchPoints: 5 }), false)).toBe(true);
    expect(showMenuEntry(iphone, true)).toBe(false);
    expect(showMenuEntry(detectDevice({ userAgent: UA.desktopChrome }), false)).toBe(false);
  });
});

describe("links in the installed app", () => {
  it("only http(s) links to another origin leave the app", () => {
    const origin = "https://insightsettle.com";
    expect(isExternalHttpLink("https://example.org/page", origin)).toBe(true);
    expect(isExternalHttpLink("http://example.org", origin)).toBe(true);
    expect(isExternalHttpLink("/dashboard", origin)).toBe(false);
    expect(isExternalHttpLink("https://insightsettle.com/help", origin)).toBe(false);
    expect(isExternalHttpLink("mailto:support@example.org", origin)).toBe(false);
    expect(isExternalHttpLink("tel:+966500000000", origin)).toBe(false);
  });
});
