import { cn } from "@/lib/utils";

const styles = {
  draft: "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200",
  pending: "border-[#fcd34d] bg-[#fef3c7] text-[#92400e] dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-[#fcd34d]",
  active: "border-[#93c5fd] bg-[#e0f2fe] text-[#1e3a5f] dark:border-blue-800/80 dark:bg-[#1e3a5f]/45 dark:text-blue-200",
  verified: "border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-700/60 dark:bg-teal-950/50 dark:text-[#5eead4]",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-[#55c98a]",
  returned: "border-red-300 bg-red-50 text-red-700 dark:border-red-700/60 dark:bg-red-950/50 dark:text-[#ff837a]",
} as const;

export function StatusBadge({ children, tone = "draft" }: { children: React.ReactNode; tone?: keyof typeof styles }) {
  return (
    <span className={cn("inline-flex items-center rounded-[4px] border px-2.5 py-0.5 text-xs font-semibold leading-4", styles[tone])}>
      {children}
    </span>
  );
}
