import { useState } from "react";
import { CreditCard, KeyRound, Settings2 } from "lucide-react";

import { ActivationForm } from "@/components/activation-form";
import { Button } from "@/components/ui/button";
import liteRoomLogo from "@/assets/lite-room-logo.png";
import type { SubscriptionState } from "@/hooks/useSubscription";

export type HardLockModalProps = {
  subscription: SubscriptionState | null;
  busy: boolean;
  onSubscribe: (email: string) => void;
  onActivate: (email: string, code: string) => void;
  onEmailSaved: (email: string) => void;
  onRenew: () => void;
  onOpenSettings: () => void;
};

/**
 * Full-screen, non-dismissible lock shown once the 14-day trial and any paid
 * window have both ended. Settings stays reachable because the settings
 * dialog renders above this layer.
 */
export function HardLockModal({
  subscription,
  busy,
  onSubscribe,
  onActivate,
  onEmailSaved,
  onRenew,
  onOpenSettings,
}: HardLockModalProps) {
  const [showCode, setShowCode] = useState(false);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-[#06060a]/92 p-4 backdrop-blur-md"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="hard-lock-title"
    >
      <div className="my-auto w-full max-w-[420px] rounded-2xl border border-[#27272a] bg-[#0c0c0f] p-5 shadow-[0_40px_120px_-30px_rgba(0,0,0,0.9)]">
        <div className="flex items-center gap-3">
          <img
            src={liteRoomLogo}
            alt=""
            className="size-10 rounded-lg object-cover ring-1 ring-white/10"
            draggable={false}
          />
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.22em] text-zinc-500">
              Lite Room AI
            </div>
            <div className="text-[15px] font-semibold text-zinc-100">
              Subscription required
            </div>
          </div>
        </div>

        <h2
          id="hard-lock-title"
          className="mt-5 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-white"
        >
          Your Lite Room subscription has expired.
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-zinc-400">
          Renew for ₦3,500/month to keep live scripture detection and
          presentation. Manual search remains available in the meantime.
        </p>

        <div className="mt-5 space-y-2">
          <Button
            type="button"
            className="brand-gradient h-10 w-full gap-2 text-white hover:brightness-110"
            onClick={onRenew}
          >
            <CreditCard className="size-4" />
            Renew Subscription (₦3,500)
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10 w-full gap-2 border-[#2b2b2f] bg-[#141416] text-zinc-200 hover:bg-[#1a1a1e]"
            onClick={() => setShowCode((value) => !value)}
          >
            <KeyRound className="size-4" />
            {showCode ? "Hide Activation Code" : "Enter Activation Code"}
          </Button>
        </div>

        {showCode ? (
          <div className="mt-4">
            <ActivationForm
              subscription={subscription}
              loading={false}
              busy={busy}
              onSubscribe={onSubscribe}
              onActivate={onActivate}
              onEmailSaved={onEmailSaved}
              showPricing={false}
            />
          </div>
        ) : null}

        <div className="mt-4 flex items-center justify-between border-t border-[#1f1f23] pt-3">
          <span className="text-[11px] text-zinc-600">
            14-day trial · 30 days per activation
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <Settings2 className="size-3.5" />
            Settings
          </button>
        </div>
      </div>
    </div>
  );
}
