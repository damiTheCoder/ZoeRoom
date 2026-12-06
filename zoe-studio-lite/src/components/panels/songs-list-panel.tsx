import { useState } from "react";
import type { RefObject } from "react";
import {
  FileMusic,
  Loader2,
  Music2,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel } from "@/components/studio-panel";
import { songDisplayTitle, type Song, type SongDraft } from "@/data/media";

type SongsListPanelProps = {
  songs: Song[];
  totalCount: number;
  selectedId: number | null;
  search: string;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  loading: boolean;
  error: string | null;
  onSearchChange: (value: string) => void;
  onSelect: (song: Song) => void;
  onCreate: () => void;
  onDelete: (id: number) => void;
  onImport: (draft: SongDraft) => void;
  className?: string;
};

export function SongsListPanel({
  songs,
  totalCount,
  selectedId,
  search,
  searchInputRef,
  loading,
  error,
  onSearchChange,
  onSelect,
  onCreate,
  onDelete,
  onImport,
  className,
}: SongsListPanelProps) {
  const [importOpen, setImportOpen] = useState(false);
  const [importTitle, setImportTitle] = useState("");
  const [importAuthor, setImportAuthor] = useState("");
  const [importLyrics, setImportLyrics] = useState("");

  const resetImport = () => {
    setImportTitle("");
    setImportAuthor("");
    setImportLyrics("");
  };

  const handleImport = () => {
    const title = importTitle.trim();
    const lyrics = importLyrics.trim();
    if (!title && !lyrics) return;
    onImport({
      title: title || "Untitled song",
      author: importAuthor.trim(),
      lyrics,
    });
    resetImport();
    setImportOpen(false);
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[#27272a] px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Music2 className="size-4 shrink-0 text-zinc-500" strokeWidth={1.9} />
          <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-zinc-100">
            Songs
          </h2>
          <Badge
            variant="outline"
            className="h-4 rounded-md border-[#303035] bg-[#1b1b1f] px-1.5 text-[10px] font-semibold text-zinc-500"
          >
            {totalCount}
          </Badge>
        </div>
        <Button
          type="button"
          size="xs"
          onClick={() => setImportOpen(true)}
          className="shrink-0 gap-1 rounded-md bg-white/[0.06] px-2 text-[11px] font-semibold text-zinc-300 hover:bg-white/[0.1]"
        >
          <Upload className="size-3" />
          Import
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={onCreate}
          className="shrink-0 gap-1 rounded-md bg-orange-500/15 px-2 text-[11px] font-semibold text-orange-300 hover:bg-orange-500/25"
        >
          <Plus className="size-3" />
          New
        </Button>
      </div>

      <div className="shrink-0 px-3 pt-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-600" />
          <Input
            ref={searchInputRef}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search songs or authors…"
            className="bg-[#0f0f11] pl-8 text-[12px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
          />
        </div>
      </div>

      <div className="relative mt-2 min-h-0 flex-1">
        <ScrollArea className="h-full">
          {loading ? (
            <div className="flex h-full min-h-40 items-center justify-center gap-2 text-[12px] text-zinc-600">
              <Loader2 className="size-4 animate-spin text-orange-400" />
              Loading songs…
            </div>
          ) : songs.length === 0 ? (
            <div className="flex h-full min-h-48 flex-col items-center justify-center px-6 text-center">
              <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                <FileMusic className="size-4 text-zinc-600" />
              </div>
              <p className="mt-3 text-[13px] font-medium text-zinc-400">
                {totalCount === 0 ? "No songs yet" : "No matching songs"}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                {totalCount === 0
                  ? "Import lyrics or create a song to use during the service."
                  : "Try a different title or author."}
              </p>
              {totalCount === 0 ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setImportOpen(true)}
                  className="mt-3 gap-1.5 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25"
                >
                  <Upload className="size-3.5" />
                  Import song
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="pb-2">
              {songs.map((song) => {
                const active = song.id === selectedId;
                return (
                  <div
                    key={song.id}
                    className={cn(
                      "group flex items-start gap-2 px-3 py-2.5 transition-colors",
                      active
                        ? "bg-orange-500/[0.08] shadow-[inset_2px_0_0_rgba(249,115,22,0.9)]"
                        : "hover:bg-white/[0.025]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(song)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span
                        className={cn(
                          "block truncate text-[12px] font-semibold",
                          active ? "text-zinc-100" : "text-zinc-300",
                        )}
                      >
                        {songDisplayTitle(song.title)}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.1em] text-zinc-600">
                        {song.author.trim() || "Unknown author"}
                      </span>
                      <span className="mt-1 block truncate text-[11px] leading-relaxed text-zinc-600">
                        {song.lyrics.trim().split("\n")[0] || "No lyrics yet"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(song.id)}
                      title="Delete song"
                      className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-zinc-700 opacity-0 transition-all hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span>
          {songs.length === totalCount
            ? `${totalCount} ${totalCount === 1 ? "song" : "songs"}`
            : `${songs.length} of ${totalCount}`}
        </span>
        <span>{error ? "Database error" : "Space presents"}</span>
      </div>

      {error ? (
        <p className="border-t border-red-500/10 bg-red-500/[0.04] px-3.5 py-2 text-[11px] text-red-400">
          {error}
        </p>
      ) : null}

      {importOpen ? (
        <Dialog open onOpenChange={setImportOpen}>
          <DialogContent className="max-h-[88vh] overflow-y-auto border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-xl">
          <div className="space-y-3">
            <DialogHeader>
              <DialogTitle className="text-base font-semibold text-white">
                Import song
              </DialogTitle>
              <DialogDescription className="text-[13px] leading-relaxed text-zinc-500">
                Paste lyrics with line breaks. They will be stored exactly as
                written and shown on the projector.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                  Title
                </span>
                <Input
                  value={importTitle}
                  onChange={(event) => setImportTitle(event.target.value)}
                  placeholder="Amazing Grace"
                  className="bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                  Author
                </span>
                <Input
                  value={importAuthor}
                  onChange={(event) => setImportAuthor(event.target.value)}
                  placeholder="John Newton"
                  className="bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
                />
              </label>
            </div>

            <label className="grid gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Lyrics
              </span>
              <textarea
                value={importLyrics}
                onChange={(event) => setImportLyrics(event.target.value)}
                rows={10}
                placeholder={"Amazing grace, how sweet the sound\nThat saved a wretch like me…"}
                className="min-h-[200px] w-full resize-y rounded-lg bg-[#0f0f11] px-3 py-2 text-[13px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600 shadow-[inset_0_0_0_1px_#2a2a2f] focus:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => setImportOpen(false)}
                className="border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleImport}
                disabled={!importTitle.trim() && !importLyrics.trim()}
                className="brand-gradient text-white hover:brightness-110"
              >
                <Upload className="size-3.5" />
                Import song
              </Button>
            </div>
          </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </Panel>
  );
}
