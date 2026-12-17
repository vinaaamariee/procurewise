import { Button } from "@/components/ui/button";
import { Home, LayoutDashboard, ShieldAlert } from "lucide-react";
import { useEffect } from "react";
import { useLocation } from "wouter";

export default function NotFound() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/access")) {
      setLocation("/access");
    }
  }, [setLocation]);

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-[#fafaf9] px-4 py-12 text-slate-900 dark:bg-[#090d16] dark:text-slate-100">
      <div className="w-full max-w-md rounded-2xl border-2 border-slate-200 bg-white p-8 text-center shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto inline-flex items-center gap-2 rounded-xl border border-[#93c5fd] bg-[#e0f2fe]/80 px-3.5 py-1.5 text-xs font-extrabold text-[#1e3a5f] dark:border-blue-800 dark:bg-[#1e3a5f]/40 dark:text-blue-200">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Error 404 · Page Not Found</span>
        </div>

        <h1 className="mt-5 font-display text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
          We couldn&apos;t find that page.
        </h1>

        <p className="mt-2.5 text-base leading-relaxed text-slate-600 dark:text-slate-400">
          The link may be outdated or moved. Head back to your workspace or the home page.
        </p>

        <div
          id="not-found-button-group"
          className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center"
        >
          <Button
            type="button"
            onClick={() => setLocation("/")}
            className="min-h-12 rounded-xl bg-[#881337] px-6 text-base font-bold text-white hover:bg-[#6b0f2b]"
          >
            <Home className="h-5 w-5" aria-hidden="true" />
            <span>Back to Home</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation("/dashboard")}
            className="min-h-12 rounded-xl border-2 px-5 text-base font-bold"
          >
            <LayoutDashboard className="h-5 w-5" aria-hidden="true" />
            <span>Dashboard</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
