import type { ReactNode } from "react";
import {
  BookOpen,
  Check,
  CreditCard,
  Cpu,
  Database,
  Globe2,
  Settings,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ActivationForm } from "@/components/activation-form";
import {
  IS_CHURCH_EDITION,
  type BibleSourcePreference,
} from "@/lib/edition";
import type { SubscriptionState } from "@/hooks/useSubscription";
import type { WalletState } from "@/hooks/useWallet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type SettingsTab = "general" | "versions" | "detection" | "subscription";

type SettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  versionsPanel?: ReactNode;
  installedTranslationCount: number;
  subscription: SubscriptionState | null;
  subscriptionLoading: boolean;
  subscriptionBusy: boolean;
  wallet: WalletState | null;
  onSubscribe: (email: string) => void;
  onActivate: (email: string, code: string) => void;
  onEmailSaved: (email: string) => void;
  bibleSource: BibleSourcePreference;
  onBibleSourceChange: (source: BibleSourcePreference) => void;
};

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  versionsPanel,
  installedTranslationCount,
  subscription,
  subscriptionLoading,
  subscriptionBusy,
  wallet,
  onSubscribe,
  onActivate,
  onEmailSaved,
  bibleSource,
  onBibleSourceChange,
}: SettingsDialogProps) {
  const subscriptionStatus = subscription?.status ?? "trial";
  const youVersionConfigured = Boolean(
    (import.meta.env.VITE_YOUVERSION_APP_KEY ?? "").trim(),
  );

  const tabClass = (active: boolean) =>
    cn(
      "flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors",
      active
        ? "brand-gradient text-white"
        : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-white">
            Lite Room settings
          </DialogTitle>
          <DialogDescription className="text-[14px] leading-relaxed text-zinc-500">
            Configure how Lite Room behaves during a live service.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#27272a] bg-[#0f0f11] p-0.5">
          <button
            type="button"
            onClick={() => onTabChange("general")}
            className={tabClass(tab === "general")}
          >
            <Settings className="size-3" />
            General
          </button>
          <button
            type="button"
            onClick={() => onTabChange("versions")}
            className={tabClass(tab === "versions")}
          >
            <BookOpen className="size-3" />
            Versions
            <span
              className={cn(
                "rounded px-1 py-0.5 text-[10px] font-semibold",
                tab === "versions"
                  ? "bg-black/15 text-white"
                  : "bg-[#1a1a1d] text-zinc-500",
              )}
            >
              {installedTranslationCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("detection")}
            className={tabClass(tab === "detection")}
          >
            <Cpu className="size-3" />
            Detection
            <span
              className={cn(
                "size-1.5 rounded-full",
                tab === "detection" ? "bg-white" : "bg-emerald-400",
              )}
            />
          </button>
          {IS_CHURCH_EDITION ? null : (
            <button
              type="button"
              onClick={() => onTabChange("subscription")}
              className={tabClass(tab === "subscription")}
            >
              <CreditCard className="size-3" />
              Subscription
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  tab === "subscription"
                    ? "bg-white"
                    : subscriptionStatus === "active"
                      ? "bg-emerald-400"
                      : subscriptionStatus === "trial"
                        ? "bg-orange-400"
                        : "bg-red-400",
                )}
              />
            </button>
          )}
        </div>

        {tab === "general" ? (
          <>
            {IS_CHURCH_EDITION ? (
              <div className="space-y-2">
                <div className="px-1">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    Bible source
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-600">
                    Choose whether Church Edition adds online YouVersion
                    versions or stays entirely on the installed offline Bible.
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => onBibleSourceChange("online")}
                    aria-pressed={bibleSource === "online"}
                    className={cn(
                      "flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors",
                      bibleSource === "online"
                        ? "border-orange-500/40 bg-orange-500/[0.06]"
                        : "border-[#27272a] bg-[#0f0f11] hover:border-zinc-600",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                        <Globe2
                          className={cn(
                            "size-4 shrink-0",
                            bibleSource === "online"
                              ? "text-orange-300"
                              : "text-zinc-500",
                          )}
                        />
                        Use YouVersion (Online)
                      </span>
                      {bibleSource === "online" ? (
                        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-orange-500 text-[#1a0d02]">
                          <Check className="size-3" strokeWidth={3} />
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-zinc-500">
                      Adds YouVersion Bible versions to the translation menu
                      and reads them online. Installed SQLite translations stay
                      available offline.
                    </p>
                    <span
                      className={cn(
                        "mt-auto text-[10px] font-semibold uppercase tracking-[0.12em]",
                        youVersionConfigured
                          ? bibleSource === "online"
                            ? "text-emerald-300"
                            : "text-zinc-600"
                          : "text-amber-300/80",
                      )}
                    >
                      {youVersionConfigured
                        ? "YouVersion App Key configured"
                        : "VITE_YOUVERSION_APP_KEY not configured"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onBibleSourceChange("offline")}
                    aria-pressed={bibleSource === "offline"}
                    className={cn(
                      "flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors",
                      bibleSource === "offline"
                        ? "border-orange-500/40 bg-orange-500/[0.06]"
                        : "border-[#27272a] bg-[#0f0f11] hover:border-zinc-600",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                        <Database
                          className={cn(
                            "size-4 shrink-0",
                            bibleSource === "offline"
                              ? "text-orange-300"
                              : "text-zinc-500",
                          )}
                        />
                        Local SQLite (Offline)
                      </span>
                      {bibleSource === "offline" ? (
                        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-orange-500 text-[#1a0d02]">
                          <Check className="size-3" strokeWidth={3} />
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-zinc-500">
                      Uses only the installed offline translations. No
                      YouVersion SDK, network request or online version list is
                      loaded.
                    </p>
                    <span className="mt-auto text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
                      Offline library
                    </span>
                  </button>
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              {[
                ["Auto-advance queue", "Move to the next slide after a verse is presented.", true],
                ["Show verse history", "Keep recent verses visible in the live display.", true],
                ["Lower-third safe area", "Keep text clear of lower-third overlays.", false],
              ].map(([title, description, checked]) => (
                <label
                  key={title as string}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-[#27272a] bg-[#0f0f11] p-3"
                >
                  <span className="flex size-4 items-center justify-center rounded border border-zinc-700 bg-zinc-900">
                    {checked ? (
                      <Check
                        className="size-3 text-orange-400"
                        strokeWidth={3}
                      />
                    ) : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-zinc-200">
                      {title as string}
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-zinc-500">
                      {description as string}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    defaultChecked={checked as boolean}
                    className="sr-only"
                  />
                </label>
              ))}
            </div>

            <div className="flex items-center justify-between rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
              <div>
                <div className="text-[13px] font-medium text-zinc-200">
                  Output resolution
                </div>
                <div className="mt-0.5 text-[12px] text-zinc-500">
                  Projector 2 · 60 fps
                </div>
              </div>
              <span className="rounded-md border border-[#2b2b2f] bg-zinc-900 px-2 py-1 font-mono text-[12px] text-zinc-400">
                1920 × 1080
              </span>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/20 bg-emerald-500/10">
                  <Cpu className="size-4 text-emerald-400" />
                </span>
                <div>
                  <div className="text-[13px] font-medium text-zinc-200">
                    Speech recognition
                  </div>
                  <div className="mt-0.5 text-[12px] text-zinc-500">
                    Cloud ASR: Deepgram Nova-3
                  </div>
                </div>
              </div>
              <span className="rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-emerald-300">
                Active
              </span>
            </div>
          </>
        ) : tab === "versions" ? (
          <div>{versionsPanel}</div>
        ) : tab === "subscription" && !IS_CHURCH_EDITION ? (
          <div className="space-y-2">
            {wallet && wallet.purchasedMinutes > 0 ? (
              <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    AI credit
                  </span>
                  <span className="font-mono text-[13px] font-semibold text-zinc-100">
                    {Math.floor(wallet.remainingMinutes / 60)}h{" "}
                    {wallet.remainingMinutes % 60}m remaining
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-[#4d7cff]"
                    style={{
                      width: `${Math.min(
                        100,
                        (wallet.remainingMinutes / wallet.purchasedMinutes) *
                          100,
                      )}%`,
                    }}
                  />
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-zinc-600">
                  {wallet.usedMinutes} of {wallet.purchasedMinutes} minutes
                  used. Credit only drains while the AI is recording.
                </p>
              </div>
            ) : null}

            <ActivationForm
              subscription={subscription}
              loading={subscriptionLoading}
              busy={subscriptionBusy}
              onSubscribe={onSubscribe}
              onActivate={onActivate}
              onEmailSaved={onEmailSaved}
            />

            <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-3 text-[12px] leading-relaxed text-zinc-500">
              Every new install includes a 14-day free trial. After that, buy
              prepaid credit at ₦750/hour — minutes roll over and only count
              while you record. Manual scripture search and presentation stay
              available without credit.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-start gap-3 rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/20 bg-emerald-500/10">
                <Cpu className="size-4 text-emerald-400" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-zinc-200">
                  100% local detection
                </div>
                <div className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">
                  References are parsed, phonetically normalized, and matched
                  against SQLite FTS5 on this computer. No API key and no
                  network request are used.
                </div>
              </div>
              <span className="mt-0.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-emerald-300">
                Offline
              </span>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
              <div>
                <div className="text-[13px] font-medium text-zinc-200">
                  Retrieval pipeline
                </div>
                <div className="mt-0.5 text-[12px] text-zinc-500">
                  Deterministic parser → phonetic normalizer → FTS5
                  paraphrase search.
                </div>
              </div>
              <span className="rounded-md border border-[#2b2b2f] bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-400">
                SQLite
              </span>
            </div>
          </div>
        )}

        <DialogFooter className="-mx-4 -mb-4 border-[#27272a] bg-[#101012]">
          {tab === "general" ? (
            <>
              <Button
                variant="outline"
                className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                className="brand-gradient text-white hover:brightness-110"
                onClick={() => onOpenChange(false)}
              >
                Save changes
              </Button>
            </>
          ) : (
            <Button
              className="brand-gradient text-white hover:brightness-110"
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
