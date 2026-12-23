import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { ArrowDown, Check, Copy, Download, Smartphone, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Sheet, SheetOverlay, SheetPortal } from "@/components/ui/sheet";
import {
  autoShowDecision,
  canUseStorage,
  currentDevice,
  currentStandalone,
  dismiss,
  getDeferredPrompt,
  markShown,
  OPEN_EVENT,
  openInstallInstructions,
  readState,
  runDeferredPrompt,
  showMenuEntry,
  snooze,
  subscribeInstall,
  wasInstalledNow,
  writeState,
  type DeviceInfo,
  type InstallVariant,
} from "@/lib/install-app";
import { useLocale, type Locale } from "@/lib/locale";
import { welcomeSeen } from "@/lib/welcome";

/* --------------------------------------------------------------- inline icons --------------------------------------------------------------- */

/** The iOS Share symbol (square with an arrow out of the top), drawn inline so it matches what Safari shows. */
export function IosShareIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon="ios-share"
    >
      <path d="M12 3.5v11" />
      <path d="M8.25 7.25 12 3.5l3.75 3.75" />
      <path d="M8.5 10H7a1.75 1.75 0 0 0-1.75 1.75v7.5C5.25 20.22 6.03 21 7 21h10c.97 0 1.75-.78 1.75-1.75v-7.5C18.75 10.78 17.97 10 17 10h-1.5" />
    </svg>
  );
}

/** "Add to Home Screen" row icon (rounded square with a plus). */
function AddSquareIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M12 8.5v7M8.5 12h7" />
    </svg>
  );
}

/** Chrome's ⋮ menu. */
function MenuDotsIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="5" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="12" cy="19" r="1.9" />
    </svg>
  );
}

/** The word on the button the user taps, shown as a small chip. */
function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- the content --------------------------------------------------------------- */

type Step = { icon: ReactNode; text: string };

export type InstallBodyProps = {
  variant: InstallVariant;
  tablet: boolean;
  ios: boolean;
  locale: Locale;
  inAppName: string | null;
  /** Chrome (Android) offered its own install dialog. */
  canInstall: boolean;
  mode: "auto" | "manual";
  /** Rendered inside the Radix dialog (title/description become its accessible name and description). */
  inDialog?: boolean | undefined;
  copied?: boolean | undefined;
  onInstall?: (() => void) | undefined;
  onLater?: (() => void) | undefined;
  onDone?: (() => void) | undefined;
  onCopyLink?: (() => void) | undefined;
};

function stepsFor(variant: InstallVariant, t: (en: string, ar: string) => string): Step[] {
  const addToHome: Step = {
    icon: <AddSquareIcon />,
    text: t(
      "Scroll down and choose “Add to Home Screen”.",
      "مرّر للأسفل واختر «إضافة إلى الشاشة الرئيسية».",
    ),
  };
  const add: Step = {
    icon: <Chip>{t("Add", "إضافة")}</Chip>,
    text: t("Tap “Add” at the top.", "اضغط «إضافة» في الأعلى."),
  };
  const safariShare: Step = {
    icon: <IosShareIcon />,
    text: t(
      "Tap the Share button in Safari’s bar. Don’t see it? Tap ••• first.",
      "اضغط زر المشاركة في شريط Safari. لا يظهر؟ اضغط ••• أولاً.",
    ),
  };
  switch (variant) {
    case "ios-safari":
    case "ios-other":
      return [safariShare, addToHome, add];
    case "ios-chrome":
      return [
        {
          icon: <IosShareIcon />,
          text: t(
            "Tap the Share button in Chrome’s address bar (or in the ••• menu).",
            "اضغط زر المشاركة في شريط العنوان في Chrome (أو من قائمة •••).",
          ),
        },
        addToHome,
        add,
      ];
    case "android-chrome":
      return [
        {
          icon: <MenuDotsIcon />,
          text: t("Tap the menu ⋮ at the top of Chrome.", "اضغط القائمة ⋮ أعلى Chrome."),
        },
        {
          icon: <AddSquareIcon />,
          text: t(
            "Choose “Install app” or “Add to Home screen”.",
            "اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».",
          ),
        },
        { icon: <Chip>{t("Install", "تثبيت")}</Chip>, text: t("Tap “Install”.", "اضغط «تثبيت».") },
      ];
    case "android-other":
      return [
        {
          icon: <MenuDotsIcon />,
          text: t("Open your browser’s menu (⋮ or ☰).", "افتح قائمة المتصفح (⋮ أو ☰)."),
        },
        {
          icon: <AddSquareIcon />,
          text: t(
            "Choose “Add to Home screen” or “Install app”.",
            "اختر «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق».",
          ),
        },
        { icon: <Chip>{t("OK", "تأكيد")}</Chip>, text: t("Confirm.", "أكّد الإضافة.") },
      ];
    default:
      return [];
  }
}

/** Pure presentation of the instructions (rendered by the bottom sheet and by the render tests). */
export function InstallAppPromptBody(props: InstallBodyProps) {
  const {
    variant,
    tablet,
    ios,
    locale,
    inAppName,
    canInstall,
    mode,
    inDialog,
    copied,
    onInstall,
    onLater,
    onDone,
    onCopyLink,
  } = props;
  const t = (en: string, ar: string) => (locale === "ar" ? ar : en);
  const steps = stepsFor(variant, t);
  const browser = ios ? "Safari" : "Chrome";
  const showSteps = !(canInstall && (variant === "android-chrome" || variant === "android-other"));

  return (
    // Header and buttons stay put; only the middle scrolls (iPhone landscape is ~390 px tall).
    <div data-install-variant={variant} className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 items-center gap-3 pe-8">
        <img
          src="/brand/icon-192.png"
          alt=""
          width={48}
          height={48}
          className="size-12 shrink-0 rounded-xl border border-border bg-white"
        />
        <div className="min-w-0">
          <DialogTitleOrHeading inDialog={inDialog}>
            {tablet
              ? t("Install Insight on your tablet", "ثبّت إنسايت على جهازك")
              : t("Install Insight on your phone", "ثبّت إنسايت على جوالك")}
          </DialogTitleOrHeading>
          <DialogDescriptionOrText inDialog={inDialog}>
            {t("Open it in one tap, like any app.", "افتحه بضغطة مثل أي تطبيق.")}
          </DialogDescriptionOrText>
        </div>
      </div>

      <div
        data-install-scroll
        className="-mx-1 grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain px-1 py-0.5"
      >
        {variant === "in-app" && (
          <div className="grid gap-2 rounded-2xl bg-accent p-3 text-sm text-accent-foreground">
            <p>
              {inAppName
                ? t(
                    `You’re in ${inAppName}’s built-in browser, which can’t add apps. Open Insight in ${browser} first.`,
                    `أنت داخل متصفح ${inAppName}، ولا يمكنه إضافة التطبيقات. افتح إنسايت في ${browser} أولاً.`,
                  )
                : t(
                    `This built-in browser can’t add apps. Open Insight in ${browser} first.`,
                    `هذا المتصفح المدمج لا يمكنه إضافة التطبيقات. افتح إنسايت في ${browser} أولاً.`,
                  )}
            </p>
            <p className="text-xs">
              {t(
                "Tap ••• or ⋮ and choose “Open in browser”, or copy the link and paste it there.",
                "اضغط ••• أو ⋮ واختر «فتح في المتصفح»، أو انسخ الرابط والصقه هناك.",
              )}
            </p>
          </div>
        )}

        {variant === "ios-other" && (
          <p className="rounded-2xl bg-accent p-3 text-sm text-accent-foreground">
            {t(
              "Easiest in Safari: open the site there, then:",
              "الأسهل في Safari: افتح الموقع فيه ثم:",
            )}
          </p>
        )}

        {canInstall && !showSteps && (
          <div className="grid gap-2">
            <Button type="button" className="h-12 w-full rounded-xl text-base" onClick={onInstall}>
              <Download className="size-5" />
              {t("Install", "تثبيت")}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              {variant === "android-chrome"
                ? t(
                    "Or from Chrome’s menu ⋮ → “Install app”.",
                    "أو من قائمة Chrome ⋮ ← «تثبيت التطبيق».",
                  )
                : t(
                    "Or from your browser’s menu → “Install app” or “Add to Home screen”.",
                    "أو من قائمة المتصفح ← «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».",
                  )}
            </p>
          </div>
        )}

        {showSteps && steps.length > 0 && (
          <ol className="grid gap-2" aria-label={t("Steps", "الخطوات")}>
            {steps.map((step, index) => (
              <li
                key={index}
                className="flex items-center gap-3 rounded-2xl border border-border bg-background p-3 text-sm leading-6"
              >
                <span
                  aria-hidden="true"
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-xs font-semibold text-primary tabular-nums"
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">{step.text}</span>
                <span
                  aria-hidden="true"
                  className="grid size-9 shrink-0 place-items-center rounded-xl bg-secondary text-primary"
                >
                  {step.icon}
                </span>
              </li>
            ))}
          </ol>
        )}

        {(variant === "in-app" || variant === "ios-other") && onCopyLink && (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full rounded-xl"
            onClick={onCopyLink}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? t("Link copied", "نُسخ الرابط") : t("Copy the link", "انسخ الرابط")}
          </Button>
        )}

        {ios && variant !== "in-app" && (
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              "Then open Insight from your Home Screen. You may need to sign in once there.",
              "بعدها افتح إنسايت من الشاشة الرئيسية، وقد تحتاج لتسجيل الدخول مرة واحدة.",
            )}
          </p>
        )}
        {variant === "ios-chrome" && (
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              "Not in the list? Open the site in Safari and follow the same steps.",
              "لا يظهر الخيار؟ افتح الموقع في Safari واتبع الخطوات نفسها.",
            )}
          </p>
        )}

        {variant === "ios-safari" && !tablet && (
          <p className="flex items-center justify-center gap-1.5 text-xs font-medium text-primary">
            <ArrowDown className="size-4 motion-safe:animate-bounce" />
            {t(
              "Share is usually in Safari’s bottom bar",
              "زر المشاركة غالباً في شريط Safari السفلي",
            )}
          </p>
        )}
      </div>

      <div data-install-actions className="grid shrink-0 grid-cols-2 gap-2">
        {mode === "auto" ? (
          <>
            <Button type="button" variant="outline" className="h-11 rounded-xl" onClick={onLater}>
              {t("Later", "لاحقاً")}
            </Button>
            <Button
              type="button"
              variant={canInstall && !showSteps ? "ghost" : "default"}
              className="h-11 rounded-xl"
              onClick={onDone}
            >
              {t("Don’t show again", "لا تظهرها مجدداً")}
            </Button>
          </>
        ) : (
          <Button type="button" className="col-span-2 h-11 rounded-xl" onClick={onDone}>
            {t("Done", "تم")}
          </Button>
        )}
      </div>
    </div>
  );
}

/* Title/description: real Radix parts inside the dialog (accessible name and description); plain elements elsewhere. */
function DialogTitleOrHeading({
  inDialog,
  children,
}: {
  inDialog?: boolean | undefined;
  children: ReactNode;
}) {
  const className = "text-lg font-bold leading-7 text-foreground";
  return inDialog ? (
    <DialogPrimitive.Title className={className}>{children}</DialogPrimitive.Title>
  ) : (
    <h2 className={className}>{children}</h2>
  );
}
function DialogDescriptionOrText({
  inDialog,
  children,
}: {
  inDialog?: boolean | undefined;
  children: ReactNode;
}) {
  const className = "text-sm text-muted-foreground";
  return inDialog ? (
    <DialogPrimitive.Description className={className}>{children}</DialogPrimitive.Description>
  ) : (
    <p className={className}>{children}</p>
  );
}

/* -------------------------------------------------------------- the bottom sheet ------------------------------------------------------------- */

/** Delay after landing on the home page, so the welcome story or a saved invitation link can take over first. */
const AUTO_DELAY_MS = 1500;
/** Users already shown this page load (storage may be blocked, so never rely on it alone to avoid a loop). */
const shownThisLoad = new Set<string>();

const getCanInstall = () => !!getDeferredPrompt();

export function InstallAppPrompt({
  userId,
  isStaff,
  pathname,
  search = "",
}: {
  userId: string | null | undefined;
  isStaff: boolean;
  pathname: string;
  /** Query string of the current page; a payment-return marker keeps the popup closed. */
  search?: string;
}) {
  const { locale, direction, text } = useLocale();
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [copied, setCopied] = useState(false);
  const canInstall = useSyncExternalStore(subscribeInstall, getCanInstall, () => false);

  useEffect(() => {
    setDevice(currentDevice());
  }, []);

  // Opens by itself only when every rule in autoShowDecision holds.
  useEffect(() => {
    if (!device || open || !userId || shownThisLoad.has(userId) || wasInstalledNow()) return;
    const decision = autoShowDecision({
      device,
      standalone: currentStandalone(),
      userId,
      isStaff,
      storageAvailable: canUseStorage(),
      pathname,
      search,
      welcomePending: !welcomeSeen(),
      state: readState(userId),
      now: Date.now(),
    });
    if (!decision.show) return;
    const timer = window.setTimeout(() => {
      shownThisLoad.add(userId);
      writeState(userId, markShown(readState(userId), Date.now()));
      setMode("auto");
      setCopied(false);
      setOpen(true);
    }, AUTO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [device, open, userId, isStaff, pathname, search]);

  // The account-menu entry.
  useEffect(() => {
    const onOpen = () => {
      setDevice(currentDevice());
      setMode("manual");
      setCopied(false);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  // Installed from Chrome's own UI while the popup was open (or at any time): never ask again.
  useEffect(
    () =>
      subscribeInstall(() => {
        if (!wasInstalledNow()) return;
        if (userId) writeState(userId, dismiss(readState(userId)));
        setOpen(false);
      }),
    [userId],
  );

  const later = useCallback(() => {
    if (mode === "auto" && userId) writeState(userId, snooze(readState(userId), Date.now()));
    setOpen(false);
  }, [mode, userId]);
  const done = useCallback(() => {
    if (userId) writeState(userId, dismiss(readState(userId)));
    setOpen(false);
  }, [userId]);
  const install = useCallback(async () => {
    const outcome = await runDeferredPrompt();
    if (outcome === "accepted") done();
    // "dismissed"/"unavailable": the prompt is used up, so the sheet falls back to the menu steps.
  }, [done]);
  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/dashboard`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, []);

  if (!device || !device.mobile) return null;
  const ipadArrow = open && device.variant === "ios-safari" && device.tablet;

  return (
    // Close (X), Esc and tapping outside count as «لاحقاً» for the automatic popup; they only close it when opened from the menu.
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) later();
      }}
    >
      <SheetPortal>
        <SheetOverlay />
        {ipadArrow && (
          <div
            aria-hidden="true"
            data-no-localize
            className="pointer-events-none fixed inset-x-0 top-2 z-[60] flex flex-col items-center gap-1 text-white"
          >
            <ArrowDown className="size-7 rotate-180 motion-safe:animate-bounce" />
            <span className="rounded-full bg-black/50 px-3 py-1 text-xs">
              {text("Share is at the top of Safari", "زر المشاركة أعلى Safari")}
            </span>
          </div>
        )}
        <DialogPrimitive.Content
          dir={direction}
          data-no-localize
          data-install-prompt
          className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-border bg-card px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] font-sans shadow-[0_-20px_40px_-20px_rgb(12_42_34/0.35)] duration-300 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom sm:bottom-4 sm:rounded-3xl sm:border"
        >
          <div
            aria-hidden="true"
            className="mx-auto -mt-2 mb-3 h-1 w-10 shrink-0 rounded-full bg-border"
          />
          <InstallAppPromptBody
            variant={device.variant}
            tablet={device.tablet}
            ios={device.ios}
            locale={locale}
            inAppName={device.inAppName}
            canInstall={canInstall}
            mode={mode}
            inDialog
            copied={copied}
            onInstall={() => void install()}
            onLater={later}
            onDone={done}
            onCopyLink={() => void copyLink()}
          />
          <DialogPrimitive.Close
            className="absolute end-4 top-4 grid size-9 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={text("Close", "إغلاق")}
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </SheetPortal>
    </Sheet>
  );
}

/* ------------------------------------------------------------ account-menu entry ------------------------------------------------------------ */

/** «تثبيت التطبيق على الجوال»: phones and tablets only, hidden once Insight runs as the installed app. */
export function InstallAppMenuItem({ onSelect }: { onSelect?: () => void }) {
  const { text } = useLocale();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const update = () =>
      setVisible(showMenuEntry(currentDevice(), currentStandalone()) && !wasInstalledNow());
    update();
    return subscribeInstall(update);
  }, []);
  if (!visible) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-10 w-full justify-start text-muted-foreground"
      onClick={() => {
        onSelect?.();
        // Let the navigation sheet finish closing so focus moves into the instructions, not back to the menu button.
        window.setTimeout(openInstallInstructions, 320);
      }}
    >
      <Smartphone />
      {text("Install the app on your phone", "تثبيت التطبيق على الجوال")}
    </Button>
  );
}
