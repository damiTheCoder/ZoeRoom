import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ReactNode } from "react";
import {
  Bell,
  BookOpen,
  Check,
  CircleHelp,
  Clapperboard,
  Cpu,
  CreditCard,
  ExternalLink,
  Keyboard,
  KeyRound,
  Layers,
  Monitor,
  MonitorPlay,
  Music2,
  Paintbrush,
  Palette,
  RefreshCw,
  Settings,
  Timer,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActivationForm } from "@/components/activation-form";
import liteRoomLogo from "@/assets/lite-room-logo.png";
import { IS_CHURCH_EDITION } from "@/lib/edition";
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
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StudioIconButton } from "@/components/studio-panel";

export type StudioTab =
  | "Scriptures"
  | "Slides"
  | "Songs"
  | "Timer"
  | "Backgrounds";

type TopNavProps = {
  activeTab: StudioTab;
  onTabChange: (tab: StudioTab) => void;
  live: boolean;
  onToggleLive: () => void;
  blackout: boolean;
  onToggleBlackout: () => void;
  onClear: () => void;
  versionsPanel?: ReactNode;
  installedTranslationCount?: number;
  museApiKey: string;
  onMuseApiKeyChange: (key: string) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onRestartEngine: () => void;
  subscription: SubscriptionState | null;
  subscriptionLoading: boolean;
  subscriptionBusy: boolean;
  wallet: WalletState | null;
  onSubscribe: (email: string) => void;
  onActivate: (email: string, code: string) => void;
  onEmailSaved: (email: string) => void;
};

const tabs: { label: StudioTab; icon: typeof BookOpen }[] = [
  { label: "Scriptures", icon: BookOpen },
  { label: "Slides", icon: Layers },
  { label: "Songs", icon: Music2 },
  { label: "Timer", icon: Timer },
  { label: "Backgrounds", icon: Paintbrush },
];

function Shortcut({ children }: { children: ReactNode }) {
  return (
    <kbd className="min-w-6 rounded border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 text-center font-mono text-[12px] font-medium text-zinc-400 shadow-[0_1px_0_rgba(255,255,255,0.06)_inset]">
      {children}
    </kbd>
  );
}

export function TopNav({
  activeTab,
  onTabChange,
  live,
  onToggleLive,
  blackout,
  onToggleBlackout,
  onClear,
  versionsPanel,
  installedTranslationCount = 0,
  museApiKey,
  onMuseApiKeyChange,
  refreshing,
  onRefresh,
  onRestartEngine,
  subscription,
  subscriptionLoading,
  subscriptionBusy,
  wallet,
  onSubscribe,
  onActivate,
  onEmailSaved,
}: TopNavProps) {
  const [theme, setTheme] = useState("midnight");
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<
    "general" | "versions" | "detection" | "subscription"
  >("general");
  const [projector, setProjector] = useState(true);
  const [stageDisplay, setStageDisplay] = useState(true);

  const handleWindowAction = (action: "close" | "minimize" | "maximize") => {
    void (async () => {
      try {
        const window = getCurrentWindow();
        if (action === "close") await window.close();
        else if (action === "minimize") await window.minimize();
        else await window.toggleMaximize();
      } catch {
        // Browser preview: there is no native window to control.
      }
    })();
  };

  const subscriptionStatus = subscription?.status ?? "trial";

  // The hard-lock modal needs to open Settings without owning its state.
  useEffect(() => {
    const openSettings = () => setSettingsOpen(true);
    window.addEventListener("literoom:open-settings", openSettings);
    return () =>
      window.removeEventListener("literoom:open-settings", openSettings);
  }, []);

  // A short hold on the refresh button escalates to a full engine restart.
  const refreshHoldRef = useRef<number | null>(null);
  const refreshLongPressedRef = useRef(false);

  const cancelRefreshHold = () => {
    if (refreshHoldRef.current !== null) {
      window.clearTimeout(refreshHoldRef.current);
      refreshHoldRef.current = null;
    }
  };

  const handleRefreshPointerDown = () => {
    refreshLongPressedRef.current = false;
    cancelRefreshHold();
    refreshHoldRef.current = window.setTimeout(() => {
      refreshHoldRef.current = null;
      refreshLongPressedRef.current = true;
      onRestartEngine();
    }, 650);
  };

  const handleRefreshClick = () => {
    if (refreshLongPressedRef.current) {
      refreshLongPressedRef.current = false;
      return;
    }
    onRefresh();
  };

  return (
    <header
      data-tauri-drag-region
      className="relative z-30 flex h-16 shrink-0 items-center gap-3.5 border-b border-[#27272a] bg-[#0a0a0b]/95 px-3.5 backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center gap-2 pr-1">
        <button
          type="button"
          onClick={() => handleWindowAction("close")}
          aria-label="Close window"
          title="Close"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#ff5f57] transition-transform hover:scale-110"
        >
          <span className="text-[9px] font-bold leading-none text-black/0 transition-colors group-hover:text-black/60">
            ×
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleWindowAction("minimize")}
          aria-label="Minimize window"
          title="Minimize"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#febc2e] transition-transform hover:scale-110"
        >
          <span className="text-[9px] font-bold leading-none text-black/0 transition-colors group-hover:text-black/60">
            −
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleWindowAction("maximize")}
          aria-label="Maximize window"
          title="Zoom"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#28c840] transition-transform hover:scale-110"
        >
          <span className="text-[9px] font-bold leading-none text-black/0 transition-colors group-hover:text-black/60">
            +
          </span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-2.5 pr-1">
        <div className="relative size-10 shrink-0">
          <img
            src={liteRoomLogo}
            alt="Lite Room"
            className="size-full object-contain"
            draggable={false}
          />
        </div>
        <div className="hidden min-w-0 min-[1024px]:block">
          <div className="text-[15px] font-semibold leading-none tracking-[-0.01em] text-zinc-100">
            Lite Room
          </div>
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-600">
            Scripture & slides
          </div>
        </div>
      </div>

      <nav className="hidden shrink-0 items-center rounded-lg bg-[#111113] p-1 min-[760px]:flex">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.label;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => onTabChange(tab.label)}
              className={cn(
                "flex h-8 items-center gap-2 rounded-md px-3 text-[13px] font-medium transition-all",
                active
                  ? "brand-gradient text-white"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
              )}
            >
              <Icon className="size-4" strokeWidth={2} />
              {tab.label}
            </button>
          );
        })}
      </nav>

      <div className="ml-auto flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleLive}
          className={cn(
            "flex h-8 items-center gap-2 rounded-md border px-3 text-[11px] font-bold tracking-[0.18em] transition-colors",
            live
              ? "border-red-500/25 bg-red-500/10 text-red-300 hover:bg-red-500/15"
              : "border-zinc-800 bg-zinc-900 text-zinc-500 hover:text-zinc-300",
          )}
          title={live ? "Pause live output" : "Resume live output"}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              live
                ? "animate-pulse bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.9)]"
                : "bg-zinc-600",
            )}
          />
          LIVE
        </button>

        <button
          type="button"
          onClick={onToggleBlackout}
          className={cn(
            "h-8 rounded-md border px-3 text-[11px] font-bold tracking-[0.16em] transition-colors",
            blackout
              ? "border-orange-500/40 bg-orange-500/15 text-orange-300"
              : "border-[#2a2a2e] bg-[#111113] text-zinc-400 hover:border-zinc-700 hover:bg-white/[0.04] hover:text-zinc-200",
          )}
          title="Black the output"
        >
          BLACK
        </button>

        <button
          type="button"
          onClick={onClear}
          className="h-8 rounded-md border border-[#2a2a2e] bg-[#111113] px-3 text-[11px] font-bold tracking-[0.16em] text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-white/[0.04] hover:text-zinc-200"
          title="Clear the live output"
        >
          CLEAR
        </button>


        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Outputs"
              aria-label="Outputs"
              className="hidden rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
            >
              <MonitorPlay />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-60 border border-[#27272a] bg-[#141416] p-1.5 text-zinc-300 shadow-2xl shadow-black/50"
          >
            <DropdownMenuLabel className="px-2 py-1.5 text-[12px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Outputs
            </DropdownMenuLabel>
            <DropdownMenuSeparator className="bg-transparent" />
            <DropdownMenuCheckboxItem
              checked={projector}
              onCheckedChange={setProjector}
              className="gap-2 px-2 py-2 focus:bg-white/[0.06] focus:text-white"
            >
              <Monitor className="size-3.5 text-zinc-500" />
              Projector 2
              <span className="ml-auto text-[11px] uppercase tracking-wider text-emerald-400">
                Online
              </span>
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={stageDisplay}
              onCheckedChange={setStageDisplay}
              className="gap-2 px-2 py-2 focus:bg-white/[0.06] focus:text-white"
            >
              <Layers className="size-3.5 text-zinc-500" />
              Stage display
              <span className="ml-auto text-[11px] uppercase tracking-wider text-zinc-500">
                Idle
              </span>
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator className="bg-transparent" />
            <DropdownMenuItem className="gap-2 px-2 py-2 text-zinc-400 focus:bg-white/[0.06] focus:text-white">
              <Settings className="size-3.5" />
              Manage outputs
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Themes"
              aria-label="Themes"
              className="hidden rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
            >
              <Palette />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-52 border border-[#27272a] bg-[#141416] p-1.5 text-zinc-300 shadow-2xl shadow-black/50"
          >
            <DropdownMenuLabel className="px-2 py-1.5 text-[12px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Stage theme
            </DropdownMenuLabel>
            <DropdownMenuSeparator className="bg-transparent" />
            <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
              <DropdownMenuRadioItem
                value="midnight"
                className="px-2 py-2 focus:bg-white/[0.06] focus:text-white"
              >
                Midnight
                <span className="ml-auto size-3 rounded-full bg-orange-500 ring-2 ring-orange-500/20" />
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="graphite"
                className="px-2 py-2 focus:bg-white/[0.06] focus:text-white"
              >
                Graphite
                <span className="ml-auto size-3 rounded-full bg-zinc-500" />
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="ember"
                className="px-2 py-2 focus:bg-white/[0.06] focus:text-white"
              >
                Ember
                <span className="ml-auto size-3 rounded-full bg-amber-500" />
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <StudioIconButton
          label="Studio"
          className="hidden min-[760px]:inline-flex"
          onClick={() => onTabChange("Slides")}
        >
          <Clapperboard />
        </StudioIconButton>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Alerts"
              aria-label="Alerts"
              className="relative hidden rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
            >
              <Bell />
              <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-orange-500 ring-2 ring-[#0a0a0b]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64 border border-[#27272a] bg-[#141416] p-1.5 text-zinc-300 shadow-2xl shadow-black/50"
          >
            <DropdownMenuLabel className="flex items-center justify-between px-2 py-1.5">
              <span className="text-[12px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                Alerts
              </span>
              <span className="rounded-full bg-orange-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-orange-400">
                2 new
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator className="bg-transparent" />
            <DropdownMenuItem className="items-start gap-2 px-2 py-2 focus:bg-white/[0.06] focus:text-white">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-400" />
              <span>
                <span className="block text-[13px] font-medium text-zinc-200">
                  Detection confidence restored
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-zinc-500">
                  Live transcription is matching above 90%.
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem className="items-start gap-2 px-2 py-2 focus:bg-white/[0.06] focus:text-white">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-orange-400" />
              <span>
                <span className="block text-[13px] font-medium text-zinc-200">
                  Projector 2 reconnected
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-zinc-500">
                  Output is ready at 1920 × 1080.
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <StudioIconButton
          label="Get help"
          className="hidden min-[760px]:inline-flex"
          onClick={() => setHelpOpen(true)}
        >
          <CircleHelp />
        </StudioIconButton>

        <StudioIconButton
          label="Refresh — hold to restart the AI engine"
          onClick={handleRefreshClick}
          onPointerDown={handleRefreshPointerDown}
          onPointerUp={cancelRefreshHold}
          onPointerLeave={cancelRefreshHold}
          onPointerCancel={cancelRefreshHold}
          onContextMenu={(event) => {
            event.preventDefault();
            onRestartEngine();
          }}
        >
          <RefreshCw className={cn(refreshing && "animate-spin")} />
        </StudioIconButton>

        <StudioIconButton
          label="Settings"
          onClick={() => {
            setSettingsTab("general");
            setSettingsOpen(true);
          }}
        >
          <Settings />
        </StudioIconButton>
      </div>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-white">
              Get help
            </DialogTitle>
            <DialogDescription className="text-[14px] leading-relaxed text-zinc-500">
              A few shortcuts to keep you moving while the service is live.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
            {[
              ["Search references / songs", "⌘ K"],
              ["Push to live", "Space"],
              ["Preview highlighted verse", "↵"],
              ["Previous / next item", "↑ ↓"],
              ["Clear queue & output", "Esc"],
            ].map(([label, shortcut]) => (
              <div
                key={label}
                className="flex items-center justify-between gap-4 text-[13px]"
              >
                <span className="text-zinc-400">{label}</span>
                <Shortcut>{shortcut}</Shortcut>
              </div>
            ))}
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-orange-500/15 bg-orange-500/[0.06] p-3">
            <Keyboard className="mt-0.5 size-4 shrink-0 text-orange-400" />
            <p className="text-[13px] leading-relaxed text-zinc-400">
              Lite Room listens for scripture references in your sermon and
              surfaces matches in real time. You always have the final say
              before anything reaches the screen.
            </p>
          </div>

          <DialogFooter className="-mx-4 -mb-4 border-[#27272a] bg-[#101012]">
            <Button
              variant="outline"
              className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
              onClick={() => setHelpOpen(false)}
            >
              Close
            </Button>
            <Button className="brand-gradient text-white hover:brightness-110">
              <ExternalLink className="size-3.5" />
              Open guide
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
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
              onClick={() => setSettingsTab("general")}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors",
                settingsTab === "general"
                  ? "brand-gradient text-white"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
              )}
            >
              <Settings className="size-3" />
              General
            </button>
            <button
              type="button"
              onClick={() => setSettingsTab("versions")}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors",
                settingsTab === "versions"
                  ? "brand-gradient text-white"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
              )}
            >
              <BookOpen className="size-3" />
              Versions
              <span
                className={cn(
                  "rounded px-1 py-0.5 text-[10px] font-semibold",
                  settingsTab === "versions"
                    ? "bg-black/15 text-white"
                    : "bg-[#1a1a1d] text-zinc-500",
                )}
              >
                {installedTranslationCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsTab("detection")}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors",
                settingsTab === "detection"
                  ? "brand-gradient text-white"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
              )}
            >
              <Cpu className="size-3" />
              Detection
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  settingsTab === "detection" ? "bg-white" : "bg-emerald-400",
                )}
              />
            </button>
            {IS_CHURCH_EDITION ? null : (
              <button
                type="button"
                onClick={() => setSettingsTab("subscription")}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors",
                  settingsTab === "subscription"
                    ? "brand-gradient text-white"
                    : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
                )}
              >
                <CreditCard className="size-3" />
                Subscription
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    settingsTab === "subscription"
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

          {settingsTab === "general" ? (
            <>
              <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-[#2b2b2f] bg-[#18181b]">
                    <KeyRound className="size-4 text-orange-400" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-zinc-200">
                      Muse API key
                    </div>
                    <div className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">
                      Meta Model API key for muse-voice-transcribe-1.0.
                      Required before you can record audio.
                    </div>
                    <Input
                      type="password"
                      value={museApiKey}
                      onChange={(event) =>
                        onMuseApiKeyChange(event.target.value)
                      }
                      placeholder="Model API key"
                      autoComplete="off"
                      spellCheck={false}
                      className="mt-2 h-9 border-[#2a2a2e] bg-[#141416] font-mono text-[12px] text-zinc-200 placeholder:text-zinc-600 focus-visible:border-orange-500/50"
                    />
                    <div className="mt-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-600">
                      Stored locally on this computer
                    </div>
                  </div>
                </div>
              </div>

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
            </>
          ) : settingsTab === "versions" ? (
            <div>{versionsPanel}</div>
          ) : settingsTab === "subscription" && !IS_CHURCH_EDITION ? (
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
                          (wallet.remainingMinutes /
                            wallet.purchasedMinutes) *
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
            {settingsTab === "general" ? (
              <>
                <Button
                  variant="outline"
                  className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                  onClick={() => setSettingsOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  className="brand-gradient text-white hover:brightness-110"
                  onClick={() => setSettingsOpen(false)}
                >
                  Save changes
                </Button>
              </>
            ) : (
              <Button
                className="brand-gradient text-white hover:brightness-110"
                onClick={() => setSettingsOpen(false)}
              >
                Close
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </header>
  );
}
