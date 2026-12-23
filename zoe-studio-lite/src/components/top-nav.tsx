import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ReactNode } from "react";
import {
  Bell,
  BookOpen,
  CircleHelp,
  Clapperboard,
  ExternalLink,
  Keyboard,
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
import liteRoomLogo from "@/assets/lite-room-logo.png";
import type { BibleSourcePreference } from "@/lib/edition";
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
import { UpdateChecker } from "@/components/update-checker";
import type { SettingsTab } from "@/components/settings-dialog";

const SettingsDialog = lazy(() =>
  import("@/components/settings-dialog").then((module) => ({
    default: module.SettingsDialog,
  })),
);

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
  bibleSource?: BibleSourcePreference;
  onBibleSourceChange?: (source: BibleSourcePreference) => void;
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
  bibleSource = "online",
  onBibleSourceChange,
}: TopNavProps) {
  const [theme, setTheme] = useState("midnight");
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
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
      className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-[#27272a] bg-[#0a0a0b]/95 px-3 backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center gap-2 pr-1">
        <button
          type="button"
          onClick={() => handleWindowAction("close")}
          aria-label="Close window"
          title="Close"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#ff5f57] transition-transform hover:scale-110"
        >
          <svg
            viewBox="0 0 10 10"
            aria-hidden="true"
            className="size-2 text-black/60 transition-colors group-hover:text-black/85"
          >
            <path
              d="M2.2 2.2l5.6 5.6M7.8 2.2L2.2 7.8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => handleWindowAction("minimize")}
          aria-label="Minimize window"
          title="Minimize"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#febc2e] transition-transform hover:scale-110"
        >
          <svg
            viewBox="0 0 10 10"
            aria-hidden="true"
            className="size-2 text-black/60 transition-colors group-hover:text-black/85"
          >
            <path
              d="M2 5h6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => handleWindowAction("maximize")}
          aria-label="Maximize window"
          title="Zoom"
          className="group flex size-3.5 items-center justify-center rounded-full bg-[#28c840] transition-transform hover:scale-110"
        >
          <svg
            viewBox="0 0 10 10"
            aria-hidden="true"
            className="size-2 text-black/60 transition-colors group-hover:text-black/85"
          >
            <path d="M1.2 4.6V1.2h3.4L1.2 4.6z" fill="currentColor" />
            <path d="M8.8 5.4v3.4H5.4L8.8 5.4z" fill="currentColor" />
          </svg>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-2.5 pr-1">
        <div className="relative size-8 shrink-0">
          <img
            src={liteRoomLogo}
            alt="Lite Room"
            className="size-full object-contain"
            draggable={false}
          />
        </div>
        <div className="hidden min-w-0 min-[1024px]:block">
          <div className="text-[13px] font-semibold leading-none tracking-[-0.01em] text-zinc-100">
            Lite Room
          </div>
          <div className="mt-0.5 text-[9px] font-semibold uppercase tracking-[0.18em] text-zinc-600">
            Scripture & slides
          </div>
        </div>
      </div>

      <nav className="hidden shrink-0 items-center rounded-lg bg-[#111113] p-[3px] min-[760px]:flex">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.label;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => onTabChange(tab.label)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-all",
                active
                  ? "brand-gradient text-white"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-200",
              )}
            >
              <Icon className="size-3.5" strokeWidth={2} />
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
            "flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[10px] font-bold tracking-[0.18em] transition-colors",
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
            "h-7 rounded-md border px-2.5 text-[10px] font-bold tracking-[0.16em] transition-colors",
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
          className="h-7 rounded-md border border-[#2a2a2e] bg-[#111113] px-2.5 text-[10px] font-bold tracking-[0.16em] text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-white/[0.04] hover:text-zinc-200"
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
              className="hidden size-8 rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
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
              className="hidden size-8 rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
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
          className="hidden size-8 min-[760px]:inline-flex"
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
              className="relative hidden size-8 rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 min-[760px]:inline-flex"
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
          className="hidden size-8 min-[760px]:inline-flex"
          onClick={() => setHelpOpen(true)}
        >
          <CircleHelp />
        </StudioIconButton>

        <StudioIconButton
          label="Refresh — hold to restart the AI engine"
          className="size-8"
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

        <UpdateChecker />

        <StudioIconButton
          label="Settings"
          className="size-8"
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

      {settingsOpen ? (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            tab={settingsTab}
            onTabChange={setSettingsTab}
            versionsPanel={versionsPanel}
            installedTranslationCount={installedTranslationCount}
            subscription={subscription}
            subscriptionLoading={subscriptionLoading}
            subscriptionBusy={subscriptionBusy}
            wallet={wallet}
            onSubscribe={onSubscribe}
            onActivate={onActivate}
            onEmailSaved={onEmailSaved}
            bibleSource={bibleSource}
            onBibleSourceChange={onBibleSourceChange ?? (() => {})}
          />
        </Suspense>
      ) : null}
    </header>
  );
}
