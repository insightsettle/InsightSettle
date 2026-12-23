/**
 * "Install Insight on your phone" (home-screen web app). Temporary until the native iOS app exists (founder, Dec 2026).
 * Pure, browser-independent rules: device/browser detection, already-installed check, route rules and the per-user
 * show/snooze/dismiss state kept in localStorage. Presentation only: nothing here touches money, auth or the database.
 */

/** Which set of instructions the popup shows. */
export type InstallVariant =
  | "ios-safari" // Share → Add to Home Screen → Add
  | "ios-chrome" // Chrome on iOS 16.4+: same Share flow from Chrome's own Share button
  | "ios-other" // Edge, Firefox and other iOS browsers: not confirmed, so "open in Safari first"
  | "in-app" // Instagram, Snapchat, WhatsApp, X, TikTok, LinkedIn, Facebook… webviews: open in a real browser first
  | "android-chrome" // menu ⋮ → Add to Home screen / Install app (or the Install button when Chrome offers it)
  | "android-other" // other Android browsers: their menu → Add to Home screen
  | "desktop"; // never shown

export type DeviceInfo = {
  variant: InstallVariant;
  /** Phone or tablet (iOS/iPadOS or Android). */
  mobile: boolean;
  tablet: boolean;
  ios: boolean;
  android: boolean;
  /** Name of the social app whose built-in browser is open, when known. */
  inAppName: string | null;
};

export type DeviceInput = { userAgent: string; platform?: string; maxTouchPoints?: number };

/** Social apps whose built-in browsers cannot add to the Home Screen. Order matters: first match wins. */
const IN_APP_BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Instagram/i, "Instagram"],
  [/Snapchat/i, "Snapchat"],
  [/WhatsApp/i, "WhatsApp"],
  [/musical_ly|TikTok|BytedanceWebview|ByteLocale/i, "TikTok"],
  [/LinkedInApp/i, "LinkedIn"],
  [/Twitter|TwitterAndroid/i, "X"],
  [/FBAN|FBAV|FB_IAB|FBIOS|Messenger/i, "Facebook"],
  [/\bLine\//i, "LINE"],
];

export function detectDevice({
  userAgent,
  platform = "",
  maxTouchPoints = 0,
}: DeviceInput): DeviceInfo {
  const ua = userAgent || "";
  // iPadOS 13+ asks for desktop sites and reports "Macintosh"; only a touch screen tells it apart from a Mac.
  const ipadDesktop = /Macintosh/i.test(ua) && (maxTouchPoints > 1 || /iPad/i.test(platform));
  const ios = /iPhone|iPad|iPod/i.test(ua) || ipadDesktop;
  const android = !ios && /Android/i.test(ua);
  const mobile = ios || android;
  const tablet = (ios && (/iPad/i.test(ua) || ipadDesktop)) || (android && !/Mobile/i.test(ua));
  const base = { mobile, tablet, ios, android };
  if (!mobile) return { ...base, variant: "desktop", inAppName: null };

  const named = IN_APP_BROWSERS.find(([pattern]) => pattern.test(ua));
  if (named) return { ...base, variant: "in-app", inAppName: named[1] };
  // Unnamed webviews: Android "; wv)" marker; on iOS a WKWebView has no "Safari/" token (checked after the
  // installed check, because the installed home-screen app also lacks it).
  if (android && /;\s*wv\)/i.test(ua)) return { ...base, variant: "in-app", inAppName: null };

  if (ios) {
    if (/CriOS\//i.test(ua)) return { ...base, variant: "ios-chrome", inAppName: null };
    if (/FxiOS\/|EdgiOS\/|OPiOS\/|OPT\/|YaBrowser\/|DuckDuckGo\/|Ddg\/|GSA\//i.test(ua))
      return { ...base, variant: "ios-other", inAppName: null };
    if (!/Safari\//i.test(ua)) return { ...base, variant: "in-app", inAppName: null };
    return { ...base, variant: "ios-safari", inAppName: null };
  }
  const chrome =
    /Chrome\/\d+/i.test(ua) &&
    !/SamsungBrowser|EdgA\/|OPR\/|Firefox|YaBrowser|UCBrowser|MiuiBrowser|HuaweiBrowser/i.test(ua);
  return { ...base, variant: chrome ? "android-chrome" : "android-other", inAppName: null };
}

export type StandaloneInput = {
  /** matchMedia("(display-mode: standalone)") etc. */
  displayModeStandalone: boolean;
  /** iOS Safari's navigator.standalone. */
  navigatorStandalone?: boolean | undefined;
  referrer?: string;
};

/** True when Insight is already running as the installed home-screen app. */
export function isStandalone({
  displayModeStandalone,
  navigatorStandalone,
  referrer = "",
}: StandaloneInput) {
  return (
    displayModeStandalone || navigatorStandalone === true || referrer.startsWith("android-app://")
  );
}

/** Read the live browser values (client only). */
export function currentStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const media = (query: string) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };
  return isStandalone({
    displayModeStandalone:
      media("(display-mode: standalone)") ||
      media("(display-mode: fullscreen)") ||
      media("(display-mode: minimal-ui)"),
    navigatorStandalone: (navigator as Navigator & { standalone?: boolean }).standalone,
    referrer: document.referrer,
  });
}

export function currentDevice(): DeviceInfo {
  if (typeof navigator === "undefined") return detectDevice({ userAgent: "" });
  return detectDevice({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
}

/* ------------------------------------------------------------------ routes ------------------------------------------------------------------ */

/** The popup opens by itself only after landing on the signed-in home. */
export const AUTO_PROMPT_ROUTES: readonly string[] = ["/dashboard"];

/** Never over these: staff console, checkout/payment, KYC upload, auth/MFA screens and the welcome story. */
const BLOCKED_PREFIXES: readonly string[] = [
  "/console",
  "/pay",
  "/checkout",
  "/verification",
  "/auth",
  "/welcome",
  "/invite",
  "/d",
];

export function routeBlocksPrompt(pathname: string) {
  return BLOCKED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Query marker set by redirects that land on the home page after a payment step
 * (`/api/public/payment-return` sends an unverified card payment to `/dashboard?payment=unverified`).
 * The popup never opens over such a landing.
 */
export const PAYMENT_RETURN_PARAM = "payment";

export function isPaymentReturn(search: string) {
  try {
    return new URLSearchParams(search).has(PAYMENT_RETURN_PARAM);
  } catch {
    return false;
  }
}

export function routeAllowsAutoPrompt(pathname: string) {
  return !routeBlocksPrompt(pathname) && AUTO_PROMPT_ROUTES.includes(pathname);
}

/* ------------------------------------------------------------------ state ------------------------------------------------------------------- */

export const SNOOZE_DAYS = 7;
export const MAX_SNOOZES = 3;
/** Shows that got no answer (page closed with the popup open); after this many it stops opening by itself. */
export const MAX_UNANSWERED_SHOWS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
export const STORAGE_PREFIX = "insight.install-app.v1.";

export type InstallPromptState = {
  v: 1;
  /** Times the popup has opened by itself for this user on this device. */
  shownCount: number;
  lastShownAt: number | null;
  /** «لاحقاً» / Later (and Close) presses; after MAX_SNOOZES the popup stops opening by itself. */
  snoozeCount: number;
  snoozedUntil: number | null;
  /** «تم» / Don't show again, or installed from the popup. */
  dismissed: boolean;
};

export const emptyState = (): InstallPromptState => ({
  v: 1,
  shownCount: 0,
  lastShownAt: null,
  snoozeCount: 0,
  snoozedUntil: null,
  dismissed: false,
});

export function storageKey(userId: string) {
  return `${STORAGE_PREFIX}${userId}`;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

/** null = nothing stored for this user on this device yet (their first time here). Corrupt values read as a fresh start. */
export function readState(
  userId: string,
  storage: StorageLike | null = browserStorage(),
): InstallPromptState | null {
  if (!storage || !userId) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey(userId));
  } catch {
    return null; // unreadable storage: canUseStorage() keeps the popup closed
  }
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<InstallPromptState> | null;
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      v: 1,
      shownCount: count(parsed.shownCount),
      lastShownAt: time(parsed.lastShownAt),
      snoozeCount: count(parsed.snoozeCount),
      snoozedUntil: time(parsed.snoozedUntil),
      dismissed: parsed.dismissed === true,
    };
  } catch {
    return emptyState();
  }
}

/** False in Safari private mode, with storage blocked or full: the popup then never opens by itself (it could not remember «تم»). */
export function canUseStorage(storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    const probe = `${STORAGE_PREFIX}probe`;
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** Returns false when the browser refuses storage (private mode, quota); the popup then simply closes. */
export function writeState(
  userId: string,
  state: InstallPromptState,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage || !userId) return false;
  try {
    storage.setItem(storageKey(userId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export const markShown = (state: InstallPromptState | null, now: number): InstallPromptState => ({
  ...(state ?? emptyState()),
  shownCount: (state?.shownCount ?? 0) + 1,
  lastShownAt: now,
});
export const snooze = (state: InstallPromptState | null, now: number): InstallPromptState => {
  const base = state ?? emptyState();
  return { ...base, snoozeCount: base.snoozeCount + 1, snoozedUntil: now + SNOOZE_DAYS * DAY_MS };
};
export const dismiss = (state: InstallPromptState | null): InstallPromptState => ({
  ...(state ?? emptyState()),
  dismissed: true,
});

/* ------------------------------------------------------------------ decision ---------------------------------------------------------------- */

export type AutoShowInput = {
  device: DeviceInfo;
  standalone: boolean;
  userId: string | null | undefined;
  isStaff: boolean;
  /** localStorage works (see canUseStorage). */
  storageAvailable: boolean;
  pathname: string;
  /** location.search of the current page (e.g. "?payment=unverified"). */
  search: string;
  /** The first-sign-in welcome story is still due (the home page is about to open it). */
  welcomePending: boolean;
  state: InstallPromptState | null;
  now: number;
};

export type AutoShowReason =
  | "show-first-time"
  | "show-after-snooze"
  | "show-unanswered"
  | "desktop"
  | "installed"
  | "signed-out"
  | "staff"
  | "route"
  | "welcome-pending"
  | "payment-return"
  | "no-storage"
  | "dismissed"
  | "snoozed"
  | "snooze-limit"
  | "unanswered-limit";

/**
 * Opens by itself only when ALL hold: phone/tablet, not installed, signed-in customer, on the home page (not console,
 * checkout/payment, KYC upload, MFA or the welcome story), and this user's state on this device allows it:
 *  - nothing stored yet → first sign-in/registration on this device → show;
 *  - shown before but never answered (page closed) → show again, until 5 shows went unanswered;
 *  - landing from a payment redirect (?payment=…) → not on that landing;
 *  - «لاحقاً» → wait 7 days; after the third «لاحقاً» it never opens by itself again;
 *  - «لا تظهرها مجدداً» / Don't show again or installed → never again;
 *  - storage blocked (private mode) → never by itself, since a dismissal could not be remembered.
 * The account-menu entry opens the instructions on demand regardless of this state.
 */
export function autoShowDecision(input: AutoShowInput): { show: boolean; reason: AutoShowReason } {
  const {
    device,
    standalone,
    userId,
    isStaff,
    storageAvailable,
    pathname,
    search,
    welcomePending,
    state,
    now,
  } = input;
  if (!device.mobile || device.variant === "desktop") return { show: false, reason: "desktop" };
  if (standalone) return { show: false, reason: "installed" };
  if (!userId) return { show: false, reason: "signed-out" };
  if (isStaff) return { show: false, reason: "staff" };
  if (!routeAllowsAutoPrompt(pathname)) return { show: false, reason: "route" };
  if (isPaymentReturn(search)) return { show: false, reason: "payment-return" };
  if (welcomePending) return { show: false, reason: "welcome-pending" };
  if (!storageAvailable) return { show: false, reason: "no-storage" };
  if (!state) return { show: true, reason: "show-first-time" };
  if (state.dismissed) return { show: false, reason: "dismissed" };
  if (state.snoozeCount >= MAX_SNOOZES) return { show: false, reason: "snooze-limit" };
  // Every answered show ends in a snooze or a dismissal, so shows minus snoozes = shows with no answer.
  if (state.shownCount - state.snoozeCount >= MAX_UNANSWERED_SHOWS)
    return { show: false, reason: "unanswered-limit" };
  if (state.snoozedUntil != null && state.snoozedUntil > now)
    return { show: false, reason: "snoozed" };
  if (state.snoozeCount > 0) return { show: true, reason: "show-after-snooze" };
  return { show: true, reason: "show-unanswered" };
}

/** The permanent account-menu entry: phones and tablets only, hidden once installed. */
export function showMenuEntry(device: DeviceInfo, standalone: boolean) {
  return device.mobile && device.variant !== "desktop" && !standalone;
}

/* ------------------------------------------------------------- browser install event -------------------------------------------------------- */

/** Chrome/Edge/Samsung on Android: the deferred native install prompt. */
export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedNow = false;
let capturing = false;
const subscribers = new Set<() => void>();
const notify = () => {
  for (const fn of subscribers) fn();
};

/** Call once on the client, as early as possible: Chrome fires beforeinstallprompt once per page load. */
export function startInstallCapture() {
  if (capturing || typeof window === "undefined") return;
  capturing = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep Chrome's own mini-infobar away; Insight offers the Install button in its popup instead.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installedNow = true;
    notify();
  });
}

export function subscribeInstall(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
export const getDeferredPrompt = () => deferredPrompt;
export const wasInstalledNow = () => installedNow;

/** Shows Chrome's install dialog. Returns the outcome, or "unavailable" when the browser no longer offers it. */
export async function runDeferredPrompt(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = deferredPrompt;
  if (!event) return "unavailable";
  // A deferred prompt can be used once.
  deferredPrompt = null;
  notify();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "unavailable";
  }
}

/* ------------------------------------------------------------------ open on demand ---------------------------------------------------------- */

export const OPEN_EVENT = "insight:install-app-open";
/** Opens the instructions from the account menu. */
export function openInstallInstructions() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_EVENT));
}

/* ----------------------------------------------------------- links in the installed app ----------------------------------------------------- */

/** A link to another site (http/https, different origin) leaves the installed app's scope. */
export function isExternalHttpLink(href: string, currentOrigin: string) {
  try {
    const url = new URL(href, currentOrigin);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin !== currentOrigin;
  } catch {
    return false;
  }
}

let handlingLinks = false;
/**
 * In the installed app only: a plain click on a link to another site (e.g. a link inside AI-written dispute text)
 * opens in the browser instead of replacing the app window. Links that already set a target, downloads, mailto/tel,
 * same-site links and anything another handler already took care of are left alone. Payment-provider redirects are
 * not link clicks and are not affected.
 */
export function startStandaloneLinkHandling() {
  if (handlingLinks || typeof document === "undefined") return;
  handlingLinks = true;
  document.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
    if (!currentStandalone() || !isExternalHttpLink(anchor.href, window.location.origin)) return;
    event.preventDefault();
    window.open(anchor.href, "_blank", "noopener,noreferrer");
  });
}
