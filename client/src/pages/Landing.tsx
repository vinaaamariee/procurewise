import { ProcureWiseLogo } from "@/components/ProcureWiseLogo";
import { GlobalAppearanceControls } from "@/components/GlobalAppearanceControls";
import { Button } from "@/components/ui/button";
import { ArrowRight, Landmark, Search, ShieldCheck } from "lucide-react";
import { Link } from "wouter";

const steps = [
  { number: "01", title: "Submit PR", description: "Attach signed PPMP & 3 quotes" },
  { number: "02", title: "Verify & Bid", description: "Officer check, PMR & RFQ" },
  { number: "03", title: "Approve", description: "BAC AOQ & HoPE award" },
  { number: "04", title: "PO & Deliver", description: "Release PO & log delivery" },
];

export default function Landing() {
  return (
    <div className="min-h-screen bg-[#fafaf9] text-slate-900 dark:bg-[#090d16] dark:text-slate-100">
      {/* Clean Single-Row Header */}
      <header className="border-b-2 border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-4 px-5 py-2.5 sm:px-8">
          <ProcureWiseLogo />
          <div className="flex items-center gap-3">
            <GlobalAppearanceControls />
            <Button
              asChild
              className="min-h-12 rounded-xl bg-[#881337] px-5 text-base font-bold text-white hover:bg-[#6b0f2b]"
            >
              <Link href="/access">Sign In</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 py-12 sm:px-8 sm:py-16">
        {/* Focused Hero */}
        <section className="text-center">
          <div className="inline-flex items-center gap-2 rounded-xl border border-[#93c5fd] bg-[#e0f2fe]/80 px-3.5 py-1.5 text-sm font-bold text-[#1e3a5f] dark:border-blue-800 dark:bg-[#1e3a5f]/40 dark:text-blue-200">
            <Landmark className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Batanes State College · Official Procurement Portal</span>
          </div>

          <h1 className="mx-auto mt-5 max-w-3xl font-display text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-5xl">
            Simple, transparent procurement for BSC.
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300 sm:text-lg">
            Submit requests, track approvals, and print COA-ready forms in one place.
          </p>
        </section>

        {/* Two Clear Side-by-Side Entry Paths */}
        <section
          aria-label="Choose how to continue"
          className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2"
        >
          {/* Path 1: Staff & Faculty Workspace */}
          <div className="flex flex-col justify-between rounded-2xl border-2 border-[#881337] bg-white p-6 shadow-md dark:bg-slate-900 sm:p-7">
            <div className="space-y-3">
              <span className="inline-block rounded-lg border border-[#fcd34d] bg-[#fef3c7] px-3 py-1 text-xs font-bold text-[#92400e] dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-[#fcd34d]">
                Staff &amp; Faculty
              </span>
              <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white">
                Open Workspace
              </h2>
              <p className="text-base text-slate-600 dark:text-slate-300">
                Sign in to create Purchase Requests, review quotes, or approve orders.
              </p>
            </div>
            <div className="mt-6">
              <Button
                asChild
                className="min-h-12 w-full rounded-xl bg-[#881337] text-base font-bold text-white hover:bg-[#6b0f2b]"
              >
                <Link href="/access">
                  <span>Sign In to Workspace</span>
                  <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" />
                </Link>
              </Button>
            </div>
          </div>

          {/* Path 2: Public Citizen / Requester Tracking */}
          <div
            aria-labelledby="citizen-tracking-title"
            className="flex flex-col justify-between rounded-2xl border-2 border-[#93c5fd] bg-[#eff6ff] p-6 shadow-sm dark:border-blue-800 dark:bg-[#1e3a5f]/25 sm:p-7"
          >
            <div className="space-y-3">
              <span className="inline-block rounded-lg border border-[#93c5fd] bg-white px-3 py-1 text-xs font-bold text-[#1e3a5f] dark:border-blue-700 dark:bg-slate-900 dark:text-blue-200">
                No Sign-In Needed
              </span>
              <h2
                id="citizen-tracking-title"
                className="text-2xl font-extrabold text-[#1e3a5f] dark:text-blue-100"
              >
                Track a Request
              </h2>
              <p className="text-base text-[#1e3a5f]/85 dark:text-blue-200/80">
                Enter the tracking code from your slip to see live request status.
              </p>
            </div>
            <div className="mt-6">
              <Link
                href="/track"
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-[#1e3a5f] bg-white px-6 text-base font-bold text-[#1e3a5f] transition-colors hover:bg-[#e0f2fe] dark:border-blue-400 dark:bg-slate-900 dark:text-blue-200 dark:hover:bg-slate-800"
              >
                <Search className="h-5 w-5" aria-hidden="true" />
                <span>Check My Request</span>
              </Link>
            </div>
          </div>
        </section>

        {/* Single Compact 4-Step Overview (No Repetition) */}
        <section id="workflow" className="mt-12">
          <p className="mb-4 text-center text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            How Small Value Procurement Moves (BSC-PRO-QP-95-1)
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {steps.map((step) => (
              <div
                key={step.number}
                className="rounded-2xl border-2 border-slate-200 bg-white p-4 text-center dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="font-mono text-sm font-extrabold text-[#881337] dark:text-rose-400">
                  {step.number}
                </div>
                <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                  {step.title}
                </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  {step.description}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="mt-8 border-t border-slate-200 dark:border-slate-800">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-3 px-5 py-6 text-sm text-slate-500 dark:text-slate-400 sm:flex-row sm:px-8">
          <ProcureWiseLogo compact />
          <p className="flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[#1e3a5f] dark:text-blue-300" aria-hidden="true" />
            <span>Batanes State College · RA 12009 &amp; COA Audit-Ready</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
