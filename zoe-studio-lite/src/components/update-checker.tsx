import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CircleArrowUp,
  Download,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StudioIconButton } from "@/components/studio-panel";
import {
  checkForUpdate,
  openDownloadUrl,
  type UpdateInfo,
} from "@/lib/updater";

type CheckState = "idle" | "checking" | "available" | "up-to-date" | "error";
type DownloadPlatform = "mac" | "windows";

const dialogCopy: Record<
  CheckState,
  { title: string; description: string; iconClass: string }
> = {
  idle: {
    title: "Software update",
    description: "Check whether a newer version of Lite Room is available.",
    iconClass: "text-zinc-400",
  },
  checking: {
    title: "Checking for updates",
    description: "Looking for the latest Lite Room release.",
    iconClass: "text-orange-400",
  },
  available: {
    title: "Update available",
    description: "A newer version of Lite Room is ready to download.",
    iconClass: "text-orange-400",
  },
  "up-to-date": {
    title: "You're up to date",
    description: "You're running the latest version of Lite Room.",
    iconClass: "text-emerald-400",
  },
  error: {
    title: "Update check failed",
    description: "We couldn't check for a new version right now.",
    iconClass: "text-red-400",
  },
};

export function UpdateChecker() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<CheckState>("idle");
  const [result, setResult] = useState<UpdateInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [opening, setOpening] = useState<DownloadPlatform | null>(null);

  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      requestRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  const runCheck = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;

    setState("checking");
    setResult(null);
    setErrorMessage("");
    setDownloadError("");
    setOpening(null);

    try {
      const info = await checkForUpdate(controller.signal);
      if (requestId !== requestRef.current) return;
      setResult(info);
      setState(info.updateAvailable ? "available" : "up-to-date");
    } catch (error) {
      if (requestId !== requestRef.current) return;
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't check for updates. Please try again.",
      );
      setState("error");
    }
  }, []);

  const resetDialog = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestRef.current += 1;
    setState("idle");
    setResult(null);
    setErrorMessage("");
    setDownloadError("");
    setOpening(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) resetDialog();
  };

  const handleTrigger = () => {
    setOpen(true);
    void runCheck();
  };

  const handleDownload = async (
    platform: DownloadPlatform,
    url: string,
  ) => {
    setDownloadError("");
    setOpening(platform);
    try {
      await openDownloadUrl(url);
    } catch {
      setDownloadError(
        "Couldn't open the download link. Please try again or visit the Lite Room website.",
      );
    } finally {
      setOpening(null);
    }
  };

  const copy = dialogCopy[state];
  const StatusIcon =
    state === "checking"
      ? Loader2
      : state === "available"
        ? CircleArrowUp
        : state === "up-to-date"
          ? CheckCircle2
          : state === "error"
            ? AlertCircle
            : CircleArrowUp;

  return (
    <>
      <StudioIconButton
        label={
          open && state === "checking"
            ? "Checking for updates…"
            : "Check for updates"
        }
        className="size-8"
        active={open}
        onClick={handleTrigger}
      >
        {open && state === "checking" ? (
          <Loader2 className="animate-spin" />
        ) : (
          <CircleArrowUp />
        )}
      </StudioIconButton>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-h-[88vh] overflow-y-auto border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
              <StatusIcon
                className={cn(
                  "size-4.5 shrink-0",
                  state === "checking" && "animate-spin",
                  copy.iconClass,
                )}
              />
              {copy.title}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-relaxed text-zinc-500">
              {copy.description}
            </DialogDescription>
          </DialogHeader>

          {state === "checking" || state === "idle" ? (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-[#27272a] bg-[#0f0f11] px-4 py-7 text-center">
              <Loader2 className="size-6 animate-spin text-orange-400" />
              <div>
                <p className="text-[14px] font-medium text-zinc-200">
                  Checking for updates…
                </p>
                <p className="mt-1 text-[12px] text-zinc-500">
                  Looking for the latest version of Lite Room.
                </p>
              </div>
            </div>
          ) : null}

          {state === "available" && result ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-orange-500/20 bg-orange-500/[0.06] p-3.5">
                <p className="flex items-center gap-2 text-[13px] font-semibold text-orange-300">
                  <CircleArrowUp className="size-4 shrink-0" />
                  Lite Room {result.latestVersion} is available
                </p>
                <p className="mt-1.5 text-[13px] leading-relaxed text-zinc-400">
                  You're on version {result.currentVersion}. Download the latest
                  installer below to update.
                </p>
              </div>

              <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  What's new
                </p>
                <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-zinc-300">
                  {result.notes}
                </p>
              </div>

              <div className="grid gap-2">
                <Button
                  type="button"
                  className="brand-gradient h-9 w-full justify-center gap-2 border-transparent text-[13px] font-semibold text-white hover:brightness-110"
                  disabled={opening !== null}
                  onClick={() => void handleDownload("mac", result.macUrl)}
                >
                  {opening === "mac" ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Download className="size-4" />
                  )}
                  {opening === "mac"
                    ? "Opening download…"
                    : "Download for macOS"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 w-full justify-center gap-2 border-[#2b2b2f] bg-transparent text-[13px] font-semibold text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                  disabled={opening !== null}
                  onClick={() =>
                    void handleDownload("windows", result.windowsUrl)
                  }
                >
                  {opening === "windows" ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Download className="size-4" />
                  )}
                  {opening === "windows"
                    ? "Opening download…"
                    : "Download for Windows"}
                </Button>
              </div>

              {downloadError ? (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/[0.06] p-2.5 text-[12px] leading-relaxed text-red-300"
                >
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  {downloadError}
                </p>
              ) : (
                <p className="text-center text-[11px] leading-relaxed text-zinc-600">
                  The installer opens securely from the Lite Room download site.
                </p>
              )}
            </div>
          ) : null}

          {state === "up-to-date" && result ? (
            <div className="rounded-lg border border-emerald-500/15 bg-emerald-500/[0.05] p-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-400" />
                <div>
                  <p className="text-[14px] font-medium text-zinc-100">
                    Lite Room {result.currentVersion} is the latest version
                  </p>
                  <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                    You're already running the newest release. Check back
                    anytime for future updates.
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {state === "error" ? (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/15 bg-red-500/[0.05] p-3.5">
              <AlertCircle className="mt-0.5 size-5 shrink-0 text-red-400" />
              <div>
                <p className="text-[13px] font-medium text-zinc-200">
                  We couldn't check for updates
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                  {errorMessage ||
                    "Check your internet connection and try again."}
                </p>
              </div>
            </div>
          ) : null}

          <DialogFooter className="-mx-4 -mb-4 border-[#27272a] bg-[#101012]">
            <Button
              type="button"
              variant="outline"
              className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
              disabled={state === "checking"}
              onClick={() => void runCheck()}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  state === "checking" && "animate-spin",
                )}
              />
              {state === "error" ? "Try again" : "Check again"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
              onClick={() => handleOpenChange(false)}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
