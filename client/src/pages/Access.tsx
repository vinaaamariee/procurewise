import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { ProcureWiseLogo } from "@/components/ProcureWiseLogo";
import { GlobalAppearanceControls } from "@/components/GlobalAppearanceControls";
import { OfficeSelect } from "@/components/OfficeSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabaseAuth, isSupabaseConfigured } from "@/lib/supabaseAuth";
import { ArrowLeft, ArrowRight, BadgeCheck, ClipboardList, Eye, EyeOff, Info, LoaderCircle, ShieldCheck, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";

type AccessMode = "sign-in" | "register";

export default function Access() {
  const { user, loading, refresh } = useAuth();
  const utils = trpc.useUtils();
  const registerMutation = trpc.auth.register.useMutation();
  const confirmUserMutation = trpc.auth.confirmUnconfirmedUser.useMutation();
  const resetPasswordMutation = trpc.auth.resetPasswordDirect.useMutation();
  const [, setLocation] = useLocation();
  const requestedMode = new URLSearchParams(window.location.search).get("mode") === "register" ? "register" : "sign-in";
  const [mode, setMode] = useState<AccessMode>(requestedMode);
  const [fullName, setFullName] = useState("");
  const [officeName, setOfficeName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [credentialMismatch, setCredentialMismatch] = useState(false);
  const [touched, setTouched] = useState({ email: false, password: false });

  useEffect(() => { setMode(requestedMode); }, [requestedMode]);
  useEffect(() => { if (user) setLocation("/dashboard"); }, [setLocation, user]);

  const emailError = touched.email && (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim()))
    ? "Enter a valid work email address."
    : "";
  const passwordError = touched.password && password.length < 6
    ? "Password must contain at least 6 characters."
    : "";

  const syncPasswordAndSignIn = async () => {
    setTouched({ email: true, password: true });
    if (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim())) {
      toast.error("Enter your registered work email address first.");
      return;
    }
    if (password.length < 6) {
      toast.error("Password must contain at least 6 characters.");
      return;
    }
    setIsSubmitting(true);
    try {
      toast.info("Synchronizing account password...");
      await resetPasswordMutation.mutateAsync({
        email: email.trim(),
        password,
      });
      const { error: signInErr } = await supabaseAuth.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInErr) throw signInErr;
      let refreshed = await refresh();
      if (!refreshed.data) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        refreshed = await refresh();
      }
      if (!refreshed.data) {
        throw new Error("Signed in, but could not load workspace profile. Please refresh.");
      }
      utils.auth.me.setData(undefined, refreshed.data);
      toast.success("Account password updated and verified! Welcome to ProcureWise.");
      setLocation("/dashboard");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not synchronize password.";
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched({ email: true, password: true });
    if (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim()) || password.length < 6) return;
    setIsSubmitting(true);
    try {
      if (mode === "sign-in") {
        let { error } = await supabaseAuth.auth.signInWithPassword({ email: email.trim(), password });
        if (error) {
          // If Supabase rejected sign-in because email is not confirmed, auto-confirm via server admin and retry
          const isUnconfirmed = error.message.toLowerCase().includes("email not confirmed") || error.message.toLowerCase().includes("not confirmed");
          if (isUnconfirmed) {
            try {
              toast.info("Account pending confirmation. Activating your account now...");
              await confirmUserMutation.mutateAsync({ email: email.trim(), password });
              const retry = await supabaseAuth.auth.signInWithPassword({ email: email.trim(), password });
              if (retry.error) throw retry.error;
              error = null;
            } catch (autoErr: unknown) {
              const autoErrMsg = autoErr instanceof Error ? autoErr.message : "";
              throw new Error(autoErrMsg || (error ? error.message : "Sign-in could not be completed."));
            }
          } else {
            setCredentialMismatch(true);
            throw error;
          }
        }
        let refreshed = await refresh();
        if (!refreshed.data) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          refreshed = await refresh();
        }
        if (!refreshed.data) {
          const failureDetail = refreshed.error?.message ? ` (${refreshed.error.message})` : "";
          throw new Error(`Your Supabase sign-in succeeded, but ProcureWise could not load your workspace profile.${failureDetail} Please contact an administrator or verify the production database configuration.`);
        }
        utils.auth.me.setData(undefined, refreshed.data);
        setLocation("/dashboard");
        return;
      }

      // Mode === "register":
      // 1. Attempt server-side admin provisioning with email_confirm: true (bypasses failed Supabase email sending)
      try {
        await registerMutation.mutateAsync({
          email: email.trim(),
          password,
          fullName: fullName.trim(),
          officeName: officeName.trim() || undefined,
        });
      } catch (regError: unknown) {
        const regMsg = regError instanceof Error ? regError.message : "";
        if (regMsg.includes("elevated") || regMsg.includes("Elevated")) {
          toast.error(regMsg);
          return;
        }
        // Fallback to client-side Supabase signUp
        console.warn("Server admin registration note:", regError);
        const { data, error } = await supabaseAuth.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim(), office_name: officeName.trim() }, emailRedirectTo: `${window.location.origin}/access` },
        });
        if (error) throw error;
        if (!data.session) {
          try {
            await confirmUserMutation.mutateAsync({ email: email.trim(), password });
          } catch {
            toast.success("Check your email to confirm the new account, then sign in.");
            setMode("sign-in");
            return;
          }
        }
      }

      // 2. Immediately sign in with the user's credentials so no email confirmation step is needed
      const { error: signInError } = await supabaseAuth.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        toast.success("Account created and activated! Please sign in with your password.");
        setMode("sign-in");
        return;
      }

      let refreshed = await refresh();
      if (!refreshed.data) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        refreshed = await refresh();
      }
      if (!refreshed.data) {
        const failureDetail = refreshed.error?.message ? ` (${refreshed.error.message})` : "";
        throw new Error(`Your account was created, but ProcureWise could not load your workspace profile.${failureDetail} Please sign in again after the account is provisioned.`);
      }
      utils.auth.me.setData(undefined, refreshed.data);
      toast.success("Account created and activated! Welcome to ProcureWise.");
      setLocation("/dashboard");
    } catch (error) {
      const message = error instanceof TypeError && error.message.toLowerCase().includes("fetch")
        ? "Unable to reach Supabase Auth. Check your internet connection and confirm that the deployed Vercel environment has the correct Supabase URL."
        : error instanceof Error ? error.message : "Authentication could not be completed.";
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const recoverPassword = async () => {
    setTouched((current) => ({ ...current, email: true }));
    if (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim())) {
      toast.error("Enter your email address first.");
      return;
    }
    if (password.length >= 6) {
      await syncPasswordAndSignIn();
      return;
    }
    setCredentialMismatch(true);
    toast.info("Please enter your desired new password (at least 6 characters) in the password field, then click 'Sync entered password & sign in now'.");
    try {
      await supabaseAuth.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/access?mode=reset`,
      });
    } catch {
      // background reset fallback
    }
  };

  const registration = mode === "register";
  return (
    <div className="min-h-screen bg-[#fafaf9] text-slate-900 dark:bg-[#090d16] dark:text-slate-100">
      {/* Clean Top Bar */}
      <header className="border-b-2 border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-4 px-5 py-2.5 sm:px-8">
          <Link href="/">
            <ProcureWiseLogo />
          </Link>
          <div className="flex items-center gap-3">
            <GlobalAppearanceControls />
            <Link
              href="/"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Home</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Centered, Calm Sign-In / Registration Card */}
      <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md flex-col justify-center px-4 py-10 sm:px-6">
        <section className="rounded-2xl border-2 border-slate-200 bg-white p-6 shadow-lg dark:border-slate-800 dark:bg-slate-900 sm:p-8">
          {/* Card Identity Header */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-2xl border-2 border-[#d2b058]/60 bg-white p-1 shadow-sm">
              <img
                src="/bsc-logo.jpg"
                alt="Batanes State College Logo"
                className="h-full w-full rounded-xl object-contain"
              />
            </div>
            <h1 className="mt-4 font-display text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              {registration ? "Create End-User Account" : "Sign in to ProcureWise"}
            </h1>
            <p className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-400">
              Batanes State College Procurement Portal
            </p>
          </div>

          {/* Pill Mode Switcher */}
          <div className="mt-6 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1.5 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setMode("sign-in")}
              className={`min-h-11 rounded-lg text-sm font-bold transition-colors ${
                !registration
                  ? "bg-white text-[#881337] shadow-xs dark:bg-slate-900 dark:text-rose-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`min-h-11 rounded-lg text-sm font-bold transition-colors ${
                registration
                  ? "bg-white text-[#881337] shadow-xs dark:bg-slate-900 dark:text-rose-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={submit} className="mt-6 space-y-4">
            {registration && (
              <div>
                <Label htmlFor="access-name" className="mb-1.5 block text-base font-bold text-slate-900 dark:text-white">
                  Full Name
                </Label>
                <Input
                  id="access-name"
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  placeholder="e.g., Maria Fe E. Pableo"
                  required
                  className="min-h-12 text-base"
                  autoComplete="name"
                />
              </div>
            )}

            {registration && (
              <div>
                <Label htmlFor="access-office" className="mb-1.5 block text-base font-bold text-slate-900 dark:text-white">
                  Office / Department
                </Label>
                <OfficeSelect
                  id="access-office"
                  value={officeName}
                  valueMode="name"
                  onChange={setOfficeName}
                  placeholder="Select your office or unit"
                  triggerClassName="min-h-12 text-base"
                />
              </div>
            )}

            <div>
              <Label htmlFor="access-email" className="mb-1.5 block text-base font-bold text-slate-900 dark:text-white">
                Work Email
              </Label>
              <Input
                id="access-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                onBlur={() => setTouched((current) => ({ ...current, email: true }))}
                placeholder="name@bsc.edu.ph"
                required
                className={`min-h-12 text-base ${emailError ? "border-red-500 focus-visible:ring-red-500" : ""}`}
                autoComplete="email"
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? "access-email-error" : undefined}
              />
              {emailError && (
                <p id="access-email-error" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">
                  {emailError}
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <Label htmlFor="access-password" className="text-base font-bold text-slate-900 dark:text-white">
                  Password
                </Label>
                {!registration && (
                  <button
                    type="button"
                    onClick={recoverPassword}
                    disabled={isRecovering || isSubmitting}
                    className="text-sm font-bold text-[#881337] hover:underline dark:text-rose-400"
                  >
                    {isRecovering ? "Sending..." : "Forgot?"}
                  </button>
                )}
              </div>
              <div className="relative">
                <Input
                  id="access-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onBlur={() => setTouched((current) => ({ ...current, password: true }))}
                  placeholder="Enter your password"
                  required
                  minLength={6}
                  className={`min-h-12 pr-12 text-base ${passwordError ? "border-red-500 focus-visible:ring-red-500" : ""}`}
                  autoComplete={registration ? "new-password" : "current-password"}
                  aria-invalid={Boolean(passwordError)}
                  aria-describedby={passwordError ? "access-password-error" : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  className="absolute right-1.5 top-1/2 flex min-h-10 min-w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-[#881337] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-rose-400"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  title={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
              {passwordError && (
                <p id="access-password-error" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">
                  {passwordError}
                </p>
              )}
            </div>

            <Button
              type="submit"
              disabled={loading || isSubmitting || isRecovering}
              className="mt-2 min-h-12 w-full rounded-xl bg-[#881337] text-base font-bold text-white hover:bg-[#6b0f2b]"
            >
              {loading || isSubmitting ? (
                <LoaderCircle className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" />
              ) : registration ? (
                <UserPlus className="mr-2 h-5 w-5" aria-hidden="true" />
              ) : (
                <ShieldCheck className="mr-2 h-5 w-5" aria-hidden="true" />
              )}
              <span>
                {isSubmitting ? "Signing in..." : registration ? "Create Account" : "Sign In"}
              </span>
              <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" />
            </Button>

            {!registration && credentialMismatch && (
              <div className="rounded-xl border-2 border-[#fcd34d] bg-[#fef3c7]/80 p-3.5 text-sm text-[#92400e] dark:border-amber-700/70 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-start gap-2">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <p className="font-semibold">
                    Password mismatch? You can sync your account password to what you typed above.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={syncPasswordAndSignIn}
                  disabled={isSubmitting || isRecovering}
                  className="mt-3 min-h-11 w-full rounded-xl bg-amber-700 text-sm font-bold text-white hover:bg-amber-800"
                >
                  Sync Entered Password &amp; Sign In
                </Button>
              </div>
            )}
          </form>

          {/* Collapsible Defense Demo Accounts Drawer (Gov Navy) */}
          {!registration && (
            <details className="mt-6 rounded-xl border border-[#93c5fd] bg-[#eff6ff] px-4 py-3 dark:border-blue-800 dark:bg-[#1e3a5f]/30">
              <summary className="cursor-pointer list-none text-sm font-bold text-[#1e3a5f] dark:text-blue-200">
                ▸ Defense Demo Accounts (6 roles)
              </summary>
              <div className="mt-3 flex flex-wrap gap-2">
                {[
                  { role: "End-User", email: "enduser.demo@bsc.edu.ph" },
                  { role: "PO", email: "officer.demo@bsc.edu.ph" },
                  { role: "Staff", email: "staff.demo@bsc.edu.ph" },
                  { role: "BAC", email: "bac.demo@bsc.edu.ph" },
                  { role: "HoPE", email: "hope.demo@bsc.edu.ph" },
                  { role: "Budget", email: "budget.demo@bsc.edu.ph" },
                ].map((d) => (
                  <button
                    key={d.email}
                    type="button"
                    onClick={() => {
                      setEmail(d.email);
                      setPassword("Password123!");
                      setTouched({ email: true, password: true });
                    }}
                    className={`min-h-9 rounded-lg border px-3 text-xs font-bold transition-colors ${
                      email === d.email
                        ? "border-[#881337] bg-[#881337] text-white"
                        : "border-[#93c5fd] bg-white text-[#1e3a5f] hover:bg-[#e0f2fe] dark:border-blue-700 dark:bg-slate-900 dark:text-blue-200"
                    }`}
                  >
                    {d.role}
                  </button>
                ))}
              </div>
            </details>
          )}
        </section>
      </main>
    </div>
  );
}
