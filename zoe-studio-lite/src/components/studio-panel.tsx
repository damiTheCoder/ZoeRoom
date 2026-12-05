import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function Panel({
  className,
  ...props
}: ComponentProps<typeof Card>) {
  return (
    <Card
      className={cn(
        "min-h-0 flex-col gap-0 overflow-hidden rounded-xl bg-[#141416] py-0 text-zinc-200 ring-0 shadow-[0_18px_40px_-32px_rgba(0,0,0,0.9)]",
        className,
      )}
      {...props}
    />
  );
}

type PanelHeaderProps = {
  title: string;
  icon?: LucideIcon;
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
};

export function PanelHeader({
  title,
  icon: Icon,
  badge,
  actions,
  className,
}: PanelHeaderProps) {
  return (
    <div
      className={cn(
        "flex h-12 shrink-0 items-center gap-2 border-b border-[#27272a] px-3.5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {Icon ? (
          <Icon className="size-4 shrink-0 text-zinc-500" strokeWidth={1.9} />
        ) : null}
        <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-zinc-100">
          {title}
        </h2>
        {badge}
      </div>
      {actions ? (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

type StudioIconButtonProps = ComponentProps<typeof Button> & {
  label: string;
  active?: boolean;
};

export function StudioIconButton({
  label,
  active,
  className,
  children,
  ...props
}: StudioIconButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      className={cn(
        "relative rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-100",
        active &&
          "bg-orange-500/10 text-orange-400 hover:bg-orange-500/15 hover:text-orange-300",
        className,
      )}
      {...props}
    >
      {children}
    </Button>
  );
}

export function StatusDot({
  className,
  pulse = false,
}: {
  className?: string;
  pulse?: boolean;
}) {
  return (
    <span className="relative flex size-1.5 shrink-0">
      {pulse ? (
        <span
          className={cn(
            "absolute inline-flex size-full animate-ping rounded-full bg-current opacity-50",
            className,
          )}
        />
      ) : null}
      <span
        className={cn(
          "relative inline-flex size-1.5 rounded-full bg-current",
          className,
        )}
      />
    </span>
  );
}
