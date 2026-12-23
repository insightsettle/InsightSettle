import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InstallAppPromptBody, type InstallBodyProps } from "./InstallAppPrompt";

const base: InstallBodyProps = { variant: "ios-safari", tablet: false, ios: true, locale: "ar", inAppName: null, canInstall: false, mode: "auto" };
const render = (overrides: Partial<InstallBodyProps>) => renderToStaticMarkup(<InstallAppPromptBody {...base} {...overrides} />);

describe("InstallAppPromptBody — iOS", () => {
  it("Arabic iPhone Safari: Share icon, three steps, Later / تم", () => {
    const html = render({});
    expect(html).toContain('data-install-variant="ios-safari"');
    expect(html).toContain("ثبّت إنسايت على جوالك");
    expect(html).toContain("افتحه بضغطة مثل أي تطبيق.");
    expect(html).toContain('data-icon="ios-share"');
    expect(html).toContain("«إضافة إلى الشاشة الرئيسية»");
    expect(html).toContain("اضغط «إضافة» في الأعلى.");
    expect(html.match(/<li /g)).toHaveLength(3);
    expect(html).toContain("لاحقاً");
    // «تم» is reserved for the menu version (it only closes); the automatic popup says what the button does.
    expect(html).toContain(">لا تظهرها مجدداً<");
    expect(html).not.toContain(">تم<");
    // Steps scroll inside the sheet; the buttons sit in a separate, pinned row after them.
    expect(html).toContain("data-install-scroll");
    expect(html.indexOf("data-install-actions")).toBeGreaterThan(html.indexOf("data-install-scroll"));
    expect(html.slice(html.indexOf("data-install-actions"))).toContain("لاحقاً");
    expect(html).toContain("زر المشاركة غالباً في شريط Safari السفلي");
    expect(html).toContain("قد تحتاج لتسجيل الدخول مرة واحدة");
    // No promises about notifications or offline use.
    expect(html).not.toMatch(/إشعار|بدون إنترنت|notification|offline/i);
  });

  it("English iPad Safari: tablet wording, no bottom-bar arrow", () => {
    const html = render({ locale: "en", tablet: true });
    expect(html).toContain("Install Insight on your tablet");
    expect(html).toContain("Add to Home Screen");
    expect(html).toContain("Don’t show again");
    expect(html).not.toContain("bottom bar");
  });

  it("Chrome on iOS uses Chrome's Share button with a Safari fallback", () => {
    const html = render({ variant: "ios-chrome", locale: "en" });
    expect(html).toContain("Chrome’s address bar");
    expect(html).toContain("Open the site in Safari");
  });

  it("Edge/Firefox on iOS: easiest in Safari, with a copy-link button (no “can’t add”)", () => {
    const html = render({ variant: "ios-other", onCopyLink: () => {} });
    expect(html).toContain("الأسهل في Safari: افتح الموقع فيه ثم:");
    expect(html).toContain("انسخ الرابط");
    const en = render({ variant: "ios-other", locale: "en", onCopyLink: () => {} });
    expect(en).toContain("Easiest in Safari: open the site there, then:");
    expect(en).not.toMatch(/can’t add|can't add/);
  });

  it("in-app browser: names the app and asks to open Safari first; no install steps", () => {
    const html = render({ variant: "in-app", inAppName: "Instagram", locale: "en", onCopyLink: () => {} });
    expect(html).toContain("Instagram’s built-in browser");
    expect(html).toContain("Open Insight in Safari first");
    expect(html).not.toContain("<ol");
  });
});

describe("InstallAppPromptBody — Android", () => {
  it("with Chrome's install prompt: one Install button instead of the steps", () => {
    const ar = render({ variant: "android-chrome", ios: false, canInstall: true });
    expect(ar).toContain("تثبيت");
    expect(ar).not.toContain("<ol");
    const en = render({ variant: "android-chrome", ios: false, canInstall: true, locale: "en" });
    expect(en).toMatch(/<button[^>]*>.*Install<\/button>/);
    expect(en).toContain("Install app");
    expect(en).not.toContain("sign in once");
  });

  it("Samsung Internet / Edge with the prompt: names the browser's menu, never Chrome", () => {
    const en = render({ variant: "android-other", ios: false, canInstall: true, locale: "en" });
    expect(en).toContain("your browser’s menu");
    expect(en).not.toContain("Chrome");
    const ar = render({ variant: "android-other", ios: false, canInstall: true });
    expect(ar).toContain("قائمة المتصفح");
    expect(ar).not.toContain("Chrome");
    const chrome = render({ variant: "android-chrome", ios: false, canInstall: true, locale: "en" });
    expect(chrome).toContain("Chrome’s menu ⋮");
  });

  it("without the prompt: menu ⋮ → Install app / Add to Home screen steps", () => {
    const html = render({ variant: "android-chrome", ios: false, locale: "en" });
    expect(html).toContain("Tap the menu ⋮ at the top of Chrome.");
    expect(html).toContain("“Install app” or “Add to Home screen”");
    expect(html.match(/<li /g)).toHaveLength(3);
    const ar = render({ variant: "android-chrome", ios: false });
    expect(ar).toContain("اضغط القائمة ⋮ أعلى Chrome.");
  });

  it("opened from the account menu: a single Done / «تم» button", () => {
    const html = render({ variant: "android-other", ios: false, mode: "manual", locale: "en" });
    expect(html).toContain(">Done<");
    expect(html).not.toContain("Later");
    expect(html).not.toContain("Don’t show again");
    const ar = render({ variant: "android-other", ios: false, mode: "manual" });
    expect(ar).toContain(">تم<");
    expect(ar).not.toContain("لا تظهرها مجدداً");
  });
});
