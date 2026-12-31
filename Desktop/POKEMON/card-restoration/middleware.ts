import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { ADMIN_SESSION_COOKIE, SUPPORT_APIS, SUPPORT_PAGES, VIEW_AS_COOKIE, lookupAdminSession, withViewAs } from "@/lib/admin-session";

// ─── COMING SOON MODE ───────────────────────────────────────────────────────
// Set to false and push to bring the full site back.
const COMING_SOON = false;
// ────────────────────────────────────────────────────────────────────────────

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Admin, accountant and support sign-in sessions (lib/admin-session.ts), looked up
  // only on admin paths. Each page and route checks the role again itself.
  const onAdminPath = pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/api/admin/");
  // Signing in and recovering a forgotten password work without a session
  const isAuthRoute = ["/api/admin/login", "/api/admin/logout", "/api/admin/forgot-password", "/api/admin/reset-password"].includes(pathname);
  const isAuthPage = ["/admin/login", "/admin/forgot-password", "/admin/reset-password"].some((p) => pathname === p || pathname.startsWith(p + "/"));
  // An admin in "View as Support" is treated as support everywhere
  const adminSession = onAdminPath
    ? withViewAs(await lookupAdminSession(request.cookies.get(ADMIN_SESSION_COOKIE)?.value), request.cookies.get(VIEW_AS_COOKIE)?.value)
    : null;
  const isFullAdmin = adminSession?.role === "admin";
  const isAccountantSession = adminSession?.role === "accountant";
  const isSupportSession = adminSession?.role === "support";
  const within = (base: string) => pathname === base || pathname.startsWith(base + "/");

  // Accountants get the tax reports and nothing else: no orders, customers or
  // settings. Any other admin page sends them back to the tax reports, and any
  // other admin API refuses them (the tax page re-checks the account itself).
  if (isAccountantSession) {
    if (pathname.startsWith("/api/admin/") && !isAuthRoute && !within("/api/admin/tax/export")) {
      return NextResponse.json({ error: "Not available to accountants" }, { status: 403 });
    }
    if (within("/admin") && !isAuthPage && !within("/admin/tax")) {
      return NextResponse.redirect(new URL("/admin/tax", request.url));
    }
  }

  // Customer support staff get order lookup, cases and email problems: no
  // money, dashboards, settings or labels. Any other admin page sends them to
  // order lookup, and any other admin API refuses them.
  if (isSupportSession) {
    if (pathname.startsWith("/api/admin/") && !isAuthRoute && !SUPPORT_APIS.some(within)) {
      return NextResponse.json({ error: "Not available to support staff" }, { status: 403 });
    }
    if (within("/admin") && !isAuthPage && !SUPPORT_PAGES.some(within)) {
      return NextResponse.redirect(new URL("/admin/support", request.url));
    }
  }

  // Admin APIs: each route checks its own role too; this backstop keeps a
  // route that forgets from being open to everyone.
  if (pathname.startsWith("/api/admin/")) {
    const isAdminSession = isFullAdmin || isAccountantSession || isSupportSession;
    if (!isAuthRoute && !isAdminSession) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.next();
  }

  // Admin auth (always runs)
  if (pathname.startsWith("/admin")) {
    if (isAuthPage) return NextResponse.next();
    if (!isFullAdmin && !isAccountantSession && !isSupportSession) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }
    return NextResponse.next();
  }

  // The new site (thecarddoc1.com) opens accounts without confirming the email
  // and marks them app_metadata.email_unproven. Orders here are matched by email
  // alone, so an unproven account gets nothing on this site, pages or API.
  const isAccountApi = pathname.startsWith("/api/account/") && !pathname.startsWith("/api/account/auth/");

  // Account portal — protect all routes except login/signup and password recovery
  if (
    (isAccountApi || pathname === "/account" || pathname.startsWith("/account/")) &&
    !pathname.startsWith("/account/login") &&
    !pathname.startsWith("/account/signup") &&
    !pathname.startsWith("/account/forgot-password") &&
    !pathname.startsWith("/account/reset-password")
  ) {
    let response = NextResponse.next({ request });

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() { return request.cookies.getAll(); },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next({ request });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    const { data: { user } } = await supabase.auth.getUser();
    if (user?.app_metadata?.email_unproven) {
      return isAccountApi
        ? NextResponse.json({ error: "Please log in at thecarddoc1.com." }, { status: 403 })
        : NextResponse.redirect("https://thecarddoc1.com/account");
    }
    // The API routes answer for themselves when nobody is signed in
    if (!user && isAccountApi) return response;
    if (!user) {
      const loginUrl = new URL("/account/login", request.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }
    return response;
  }

  // Coming soon — rewrite all public pages to homepage.
  // /privacy must always be accessible (Meta Platform Terms require it to be public).
  if (COMING_SOON && pathname !== "/" && pathname !== "/privacy" && !pathname.startsWith("/privacy/")) {
    return NextResponse.rewrite(new URL("/", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/admin/:path*",
    "/api/account/:path*",
    "/admin/:path*",
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.png|.*\\.jpg|.*\\.jpeg|.*\\.svg|.*\\.webp).*)",
  ],
};
