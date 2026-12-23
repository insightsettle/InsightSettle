import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { supabase } from "@/integrations/supabase/client";
import { LanguageToggle } from "@/components/site/LanguageToggle";
import { LocaleProvider, useLocale } from "@/lib/locale";
import { Toaster } from "@/components/ui/sonner";
import { startInstallCapture, startStandaloneLinkHandling } from "@/lib/install-app";

function NotFoundComponent() {
  const { text } = useLocale();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <LanguageToggle className="absolute end-4 top-4" />
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">{text("Page not found")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {text("The page you're looking for doesn't exist or has been moved.")}
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {text("Go home")}
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  const { text } = useLocale();
  useEffect(() => {
    reportLovableError(error instanceof Error ? error : new Error(String(error)), { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <LanguageToggle className="absolute end-4 top-4" />
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {text("This page didn't load")}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {text("Something went wrong on our end. You can try refreshing or head back home.")}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {text("Try again")}
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            {text("Go home")}
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // viewport-fit=cover lets env(safe-area-inset-*) report the notch and home indicator (0 elsewhere).
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      // Home-screen web app (temporary until the native iOS app). No service worker: see STATUS.md.
      { name: "application-name", content: "Insight" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "Insight" },
      // "default" keeps page content below the iOS status bar on every page (public, auth and app).
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      { title: "Insight | Secure Escrow" },
      {
        name: "description",
        content: "Secure escrow for buyers, sellers, freelancers, and growing teams.",
      },
      { name: "author", content: "Insight" },
      { property: "og:title", content: "Insight | Secure Escrow" },
      {
        property: "og:description",
        content: "Provider-held funds, clear deal rules, and documented dispute resolution.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
      { rel: "icon", href: "/brand/insight-mark.svg", type: "image/svg+xml" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      // Opaque 180×180 (iOS paints transparent corners black).
      { rel: "apple-touch-icon", sizes: "180x180", href: "/brand/app/apple-touch-icon-180.png" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Readex+Pro:wght@400;500;600;700&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" dir="ltr">
      <head>
        <HeadContent />
      </head>
      <body>
        <LocaleProvider>
          {children}
          <Scripts />
        </LocaleProvider>
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  // Chrome (Android) fires beforeinstallprompt once per page load, possibly before the signed-in app mounts.
  // In the installed home-screen app, links to other sites open in the browser instead of replacing the app.
  useEffect(() => {
    startInstallCapture();
    startStandaloneLinkHandling();
  }, []);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      router.invalidate();
      if (event !== "SIGNED_OUT") queryClient.invalidateQueries();
    });
    return () => data.subscription.unsubscribe();
  }, [queryClient, router]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />
      <AppToaster />
    </QueryClientProvider>
  );
}

function AppToaster() {
  const { direction } = useLocale();
  return <Toaster position="top-center" dir={direction} closeButton toastOptions={{ classNames: { success: "[&_[data-icon]]:text-primary" } }} />;
}
