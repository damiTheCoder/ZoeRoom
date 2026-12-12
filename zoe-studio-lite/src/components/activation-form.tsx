import { useEffect, useState } from "react";
import { CreditCard, KeyRound, Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { SubscriptionState } from "@/hooks/useSubscription";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-NG", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export type ActivationFormProps = {
  subscription: SubscriptionState | null;
  loading: boolean;
  busy: boolean;
  onSubscribe: (email: string) => void;
  onActivate: (email: string, code: string) => void;
  onEmailSaved: (email: string) => void;
  showPricing?: boolean;
};

export function ActivationForm({
  subscription,
  loading,
  busy,
  onSubscribe,
  onActivate,
  onEmailSaved,
  showPricing = true,
}: ActivationFormProps) {
  const [email, setEmail] = useState(subscription?.email ?? "");
  const [code, setCode] = useState("");

  useEffect(() => {
    if (subscription?.email) setEmail(subscription.email);
  }, [subscription?.email]);

  const status = subscription?.status ?? (loading ? null : "expired");
  const emailValid = EMAIL_PATTERN.test(email.trim());

  const statusText =
    status === "active"
      ? `Active Subscription (Renews on ${formatDate(
          subscription?.expiresAt ?? subscription?.renewsOn ?? null,
        )})`
      : status === "trial"
        ? `Free Trial (${subscription?.daysRemaining ?? 0} ${
            subscription?.daysRemaining === 1 ? "day" : "days"
          } remaining)`
        : status === "expired"
          ? "Expired"
          : "Checking your subscription…";

  const badge =
    status === "active"
      ? {
          label: "Active",
          className:
            "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
        }
      : status === "trial"
        ? {
            label: "Free Trial",
            className: "border-orange-500/25 bg-orange-500/10 text-orange-300",
          }
        : status === "expired"
          ? {
              label: "Expired",
              className: "border-red-500/25 bg-red-500/10 text-red-300",
            }
          : {
              label: "Checking",
              className: "border-zinc-700 bg-zinc-800/40 text-zinc-400",
            };

  const handleEmailBlur = () => {
    if (emailValid) onEmailSaved(email.trim().toLowerCase());
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (code.trim() && emailValid) {
          onActivate(email, code);
        } else if (emailValid) {
          onSubscribe(email);
        }
      }}
    >
      <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-4">
        {showPricing ? (
          <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-zinc-200">
                  Lite Room AI
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-[24px] font-semibold tracking-tight text-white">
                    ₦3,500
                  </span>
                  <span className="text-[12px] text-zinc-500">/ month</span>
                </div>
              </div>
              <span
                className={cn(
                  "mt-0.5 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em]",
                  badge.className,
                )}
              >
                {badge.label}
              </span>
            </div>

            <div className="mt-3 flex items-start gap-2 rounded-md border border-[#27272a] bg-[#141416] p-2.5">
              <CreditCard className="mt-0.5 size-3.5 shrink-0 text-orange-400" />
              <p className="text-[12.5px] leading-relaxed text-zinc-300">
                {statusText}
              </p>
            </div>
          </>
        ) : null}

        <label className="mt-3 block text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500">
          Your email address (used for payment)
        </label>
        <div className="relative mt-1.5">
          <Mail className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            onBlur={handleEmailBlur}
            placeholder="pastor@church.com"
            autoComplete="email"
            spellCheck={false}
            className="h-9 border-[#2b2b2f] bg-[#0b0b0d] pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-600"
          />
        </div>

        {showPricing ? (
          <>
            <Button
              type="button"
              className="brand-gradient mt-3 h-9 w-full gap-2 text-white hover:brightness-110"
              disabled={busy || !emailValid}
              onClick={() => {
                if (!emailValid) return;
                onEmailSaved(email.trim().toLowerCase());
                onSubscribe(email);
              }}
            >
              <CreditCard className="size-3.5" />
              Subscribe for ₦3,500/month
            </Button>
            <p className="mt-2 text-center text-[10px] uppercase tracking-[0.12em] text-zinc-600">
              Secure checkout via Paystack
            </p>
          </>
        ) : null}
      </div>

      <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-4">
        <div className="flex items-center gap-2 text-[12px] font-medium text-zinc-300">
          <KeyRound className="size-3.5 text-emerald-400" />
          Already paid? Paste your activation code
        </div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
          After checkout, copy the activation code from the confirmation page
          and paste it here along with the email you paid with.
        </p>

        <label className="mt-3 block text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500">
          Paste activation code
        </label>
        <textarea
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="Paste the long code from your payment confirmation page"
          rows={4}
          spellCheck={false}
          className="mt-1.5 w-full resize-none rounded-md border border-[#2b2b2f] bg-[#0b0b0d] p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300 outline-none placeholder:text-zinc-600 focus-visible:border-zinc-600"
        />

        <Button
          type="submit"
          className="mt-3 h-9 w-full gap-2 bg-emerald-500 text-emerald-950 hover:bg-emerald-400"
          disabled={busy || !emailValid || code.trim().length < 10}
        >
          <KeyRound className="size-3.5" />
          {busy ? "Activating…" : "Activate"}
        </Button>
        <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
          Codes are bound to the email address used for payment and unlock 30
          days of access.
        </p>
      </div>
    </form>
  );
}
