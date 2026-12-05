import { useMemo, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { InstalledTranslation } from "@/hooks/use-versions";

type VersionManagerProps = {
  installed: InstalledTranslation[];
  selectedId: string;
  onSelect: (translationId: string) => void;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
};

function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "success";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em]",
        tone === "success"
          ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-400"
          : "border-[#2e2e33] bg-[#1a1a1d] text-zinc-500",
      )}
    >
      {children}
    </span>
  );
}

export function VersionManager({
  installed,
  selectedId,
  onSelect,
  loading = false,
  error = null,
  onRefresh,
}: VersionManagerProps) {
  const [filter, setFilter] = useState("");

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return installed;
    return installed.filter((translation) =>
      `${translation.shortName} ${translation.name} ${translation.id}`
        .toLowerCase()
        .includes(needle),
    );
  }, [installed, filter]);

  const totalVerses = useMemo(
    () =>
      installed.reduce(
        (total, translation) => total + translation.verseCount,
        0,
      ),
    [installed],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[15px] font-semibold text-zinc-100">
            <BookOpen className="size-4 text-orange-400" />
            Bible versions
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            All translations are stored locally in SQLite and work offline.
            Choose any version to update the scripture browser and live
            detection lookups.
          </p>
        </div>
        {onRefresh ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onRefresh}
            disabled={loading}
            className="h-7 shrink-0 gap-1.5 border-[#2e2e33] bg-[#17171a] text-[12px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
            Refresh
          </Button>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-[#27272a] bg-[#0f0f11] px-3 py-2">
        <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
          <HardDrive className="size-3 text-emerald-400" />
          Installed
          <span className="rounded border border-[#2e2e33] bg-[#1a1a1d] px-1 py-0.5 text-[10px] tracking-normal text-zinc-600">
            {installed.length}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-zinc-600">
          <span>{totalVerses.toLocaleString()} verses</span>
          <span className="size-0.5 rounded-full bg-zinc-700" />
          <span>Offline ready</span>
        </div>
      </div>

      {error ? (
        <div className="flex items-start gap-2 rounded-md border border-red-500/20 bg-red-500/[0.06] p-2.5 text-[12px] leading-relaxed text-red-300">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0">
            <div className="font-medium">Could not load the Bible library</div>
            <div className="mt-0.5 text-red-300/70">{error}</div>
          </div>
        </div>
      ) : null}

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-600" />
        <Input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter installed versions"
          className="h-8 border-[#2e2e33] bg-[#18181b] pl-8 text-[13px] text-zinc-200 placeholder:text-zinc-600 focus-visible:border-orange-500/40 focus-visible:ring-orange-500/15"
        />
      </div>

      <ScrollArea className="h-[340px] rounded-lg border border-[#27272a] bg-[#0f0f11]">
        <div className="space-y-1 p-1.5">
          {loading && installed.length === 0 ? (
            <div className="flex h-56 flex-col items-center justify-center gap-2 text-[12px] text-zinc-500">
              <Loader2 className="size-4 animate-spin text-orange-400" />
              Loading the local Bible library…
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-56 flex-col items-center justify-center px-6 text-center text-[12px] text-zinc-600">
              {installed.length === 0
                ? "No translations found. Build the Bible database with the eBible scripts."
                : "No translations match this filter."}
            </div>
          ) : (
            filtered.map((translation) => {
              const selected = translation.id === selectedId;

              return (
                <div
                  key={translation.id}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md border px-3 py-2.5 transition-colors",
                    selected
                      ? "border-orange-500/30 bg-orange-500/[0.07]"
                      : "border-transparent hover:border-[#2b2b2f] hover:bg-white/[0.025]",
                  )}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[#2e2e33] bg-[#18181b] text-[11px] font-bold tracking-[0.06em] text-zinc-300">
                    {translation.shortName}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-zinc-200">
                        {translation.name}
                      </span>
                      {selected ? (
                        <Badge tone="success">
                          <Check className="size-3" />
                          Selected
                        </Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-600">
                      <span className="font-mono text-zinc-700">
                        {translation.id}
                      </span>
                      <span className="size-0.5 rounded-full bg-zinc-700" />
                      <span>{translation.verseCount.toLocaleString()} verses</span>
                    </div>
                  </div>
                  {!selected ? (
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => onSelect(translation.id)}
                      className="brand-gradient h-7 shrink-0 px-2.5 text-[11px] font-semibold text-white hover:brightness-110"
                    >
                      Use
                    </Button>
                  ) : (
                    <Badge tone="success">Active</Badge>
                  )}
                </div>
              );
            })
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
