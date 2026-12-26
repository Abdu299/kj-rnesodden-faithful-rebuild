import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { SITE_IMAGE } from "../lib/site";
import { Credit } from "../components/Credit";
import { SiteHeader } from "../components/SiteHeader";
import { UmamiPhoneClicks } from "../components/UmamiPhoneClicks";
import { UMAMI_WEBSITE_ID } from "../lib/umami";
import { Analytics } from "@vercel/analytics/react";

function NotFoundComponent() {
  return (
    <>
    <SiteHeader />
    <div className="flex min-h-[70vh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Siden finnes ikke</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Siden du leter etter finnes ikke, eller den er flyttet.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Til forsiden
          </Link>
        </div>
      </div>
    </div>
    </>
  );
}

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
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
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      // Google Search Console (Onlinemarkedsføring.no). Må ikke fjernes, da mister vi tilgangen.
      { name: "google-site-verification", content: "nH1EK5qc3e244DmZ0Dwqv48w5sl1JICXtRPAnwipmh8" },
      // Bing Webmaster Tools, oystein.owesen@gmail.com (2026-11-27). Må ikke fjernes.
      { name: "msvalidate.01", content: "2F4D4606C4D48A4F26FEBC9973E9730E" },
      { title: "KjørNesodden | Rask levering på Nesodden" },
      {
        name: "description",
        content:
          "KjørNesodden tilbyr rask og rimelig levering fra restauranter og lokale butikker på Nesodden.",
      },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "KjørNesodden" },
      { property: "og:locale", content: "nb_NO" },
      { property: "og:image", content: SITE_IMAGE },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap",
      },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/images/kjornesodden-ikon.png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="nb">
      <head>
        <HeadContent />
        <script
          // ?ikke-tell=1 slår av Umami-telling i denne nettleseren (egne besøk). ?ikke-tell=0 slår den på igjen.
          dangerouslySetInnerHTML={{
            __html:
              'try{var m=location.search.match(/[?&]ikke-tell=([01])/);if(m){m[1]==="1"?localStorage.setItem("umami.disabled","1"):localStorage.removeItem("umami.disabled")}}catch(e){}',
          }}
        />
        <script
          defer
          src="/k/s.js"
          data-website-id={UMAMI_WEBSITE_ID}
          data-host-url="/k"
          data-domains="www.kjornesodden.no,kjornesodden.no"
        ></script>
      </head>
      <body>
        {children}
        <Analytics />
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const hasFooter = pathname === "/" || pathname.startsWith("/restauranter/");

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />
      <UmamiPhoneClicks />
      {!hasFooter && <Credit />}
    </QueryClientProvider>
  );
}
