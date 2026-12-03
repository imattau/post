"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Pin, Archive, Trash2, Search } from "lucide-react";
import { toast } from "sonner";
import { putNode, getNodes, deleteNode } from "@/lib/db/poly";
import { useSettingsStore } from "@/lib/stores/settings";
import { publishAppDataItem, deleteAppDataItem, syncAppDataItems } from "@/lib/nostr-app-data";
import { generateId } from "@/lib/utils";
import EmptyState from "@/components/EmptyState";

interface NoteItem {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  archived: boolean;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

type NoteFilter = "all" | "pinned" | "archived";

export default function NotesPage() {
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const sortOrder = (useSettingsStore((s) => s.values["notes-sort-order"]) ?? "updated") as string;
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    getNodes<NoteItem>("note").then((loaded) => {
      if (!active) return;
      const sorted = [...loaded].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
      setNotes(sorted);
      if (sorted[0]) setSelectedId(sorted[0].id);
      setLoading(false);

      void syncAppDataItems<NoteItem>("note").then(async (remote) => {
        if (!active || remote.length === 0) return;
        const merged = new Map(sorted.map((n) => [n.id, n]));
        let changed = false;
        for (const r of remote) {
          const existing = merged.get(r.id);
          if (!existing || r.updatedAt > existing.updatedAt) {
            merged.set(r.id, r);
            changed = true;
            await putNode("note", r.id, r as unknown as Record<string, unknown>, `${r.title} ${r.content}`);
          }
        }
        if (changed && active) {
          setNotes(Array.from(merged.values()));
        }
      });
    });
    return () => {
      active = false;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => {
        if (filter === "pinned") return n.pinned && !n.archived;
        if (filter === "archived") return n.archived;
        return !n.archived;
      })
      .filter((n) => !q || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q))
      .sort((a, b) => {
        const pinDiff = Number(b.pinned) - Number(a.pinned);
        if (pinDiff !== 0) return pinDiff;
        if (sortOrder === "title") return (a.title || "").localeCompare(b.title || "");
        if (sortOrder === "created") return b.createdAt - a.createdAt;
        return b.updatedAt - a.updatedAt;
      });
  }, [notes, filter, query, sortOrder]);

  const selected = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? filtered[0] ?? null,
    [notes, selectedId, filtered]
  );

  const persistNote = async (note: NoteItem) => {
    await putNode("note", note.id, note as unknown as Record<string, unknown>, `${note.title} ${note.content}`);
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      void publishAppDataItem("note", note);
    }, 700);
  };

  const handleCreate = async () => {
    const now = Date.now();
    const note: NoteItem = {
      id: generateId(),
      title: "Untitled note",
      content: "",
      pinned: false,
      archived: false,
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    setNotes((prev) => [note, ...prev]);
    setSelectedId(note.id);
    setFilter("all");
    await persistNote(note);
  };

  const updateSelected = (patch: Partial<NoteItem>) => {
    if (!selected) return;
    const updated: NoteItem = { ...selected, ...patch, updatedAt: Date.now() };
    setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
    void persistNote(updated);
  };

  const handleDelete = async (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    if (selectedId === id) setSelectedId(null);
    await deleteNode(id);
    void deleteAppDataItem("note", id);
    toast.success("Note deleted");
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 grid grid-cols-[200px_minmax(0,1fr)] lg:grid-cols-[220px_300px_minmax(0,1fr)] divide-x divide-border">
      {/* Sidebar */}
      <aside className="bg-sidebar flex flex-col min-h-0 px-4 pt-[25px] pb-4">
        <h1 className="text-[22px] font-semibold text-text-near-white">Notes</h1>
        <p className="mt-1 text-[11px] text-text-secondary">Private encrypted notes</p>

        <button
          onClick={() => void handleCreate()}
          className="mt-6 h-11 w-full rounded-pill bg-brand text-white text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer hover:brightness-110 transition-all"
        >
          <Plus size={16} />
          New note
        </button>

        <nav className="mt-6 flex flex-col gap-1.5">
          {(
            [
              { id: "all", label: "All notes" },
              { id: "pinned", label: "Pinned" },
              { id: "archived", label: "Archived" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              onClick={() => setFilter(item.id)}
              className={`h-9 px-3 rounded-[10px] text-left text-[13px] font-medium cursor-pointer transition-all ${
                filter === item.id
                  ? "bg-surface-active text-white"
                  : "text-text-secondary hover:text-text-near-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      {/* List */}
      <div className="bg-canvas flex flex-col min-h-0 overflow-hidden">
        <div className="p-4 border-b border-border">
          <div className="flex items-center gap-2 h-9 px-3 rounded-pill bg-sidebar border border-border">
            <Search size={14} className="text-text-tertiary" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notes…"
              className="flex-1 bg-transparent border-none outline-none text-[12px] text-text-primary placeholder-text-placeholder"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {loading ? (
            <p className="text-[12px] text-text-tertiary p-3">Loading notes…</p>
          ) : filtered.length === 0 ? (
            <EmptyState
              title={query.trim() ? "No matching notes" : "No notes yet"}
              description="Create a private note to capture thoughts, drafts, or snippets."
            />
          ) : (
            filtered.map((note) => (
              <button
                key={note.id}
                onClick={() => setSelectedId(note.id)}
                className={`w-full text-left p-3.5 rounded-[12px] border transition-all cursor-pointer ${
                  selected?.id === note.id
                    ? "bg-surface-active border-brand"
                    : "bg-sidebar border-border hover:brightness-110"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-text-near-white truncate flex-1">
                    {note.title || "Untitled note"}
                  </span>
                  {note.pinned && <Pin size={12} className="text-brand-light flex-shrink-0" />}
                </div>
                <p className="text-[11px] text-text-tertiary truncate mt-1">
                  {note.content || "Empty note"}
                </p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Editor */}
      <div className="bg-dock hidden lg:flex flex-col min-h-0">
        {selected ? (
          <>
            <div className="flex items-center gap-2 px-6 py-4 border-b border-border">
              <input
                type="text"
                value={selected.title}
                onChange={(e) => updateSelected({ title: e.target.value })}
                placeholder="Note title"
                className="flex-1 bg-transparent border-none outline-none text-[18px] font-semibold text-text-near-white placeholder-text-placeholder"
              />
              <button
                onClick={() => updateSelected({ pinned: !selected.pinned })}
                aria-label="Pin note"
                className={`h-8 w-8 rounded-lg border flex items-center justify-center cursor-pointer ${
                  selected.pinned ? "bg-surface-active border-brand text-brand-light" : "border-border text-text-secondary"
                }`}
              >
                <Pin size={14} />
              </button>
              <button
                onClick={() => updateSelected({ archived: !selected.archived })}
                aria-label="Archive note"
                className={`h-8 w-8 rounded-lg border flex items-center justify-center cursor-pointer ${
                  selected.archived ? "bg-surface-active border-brand text-brand-light" : "border-border text-text-secondary"
                }`}
              >
                <Archive size={14} />
              </button>
              <button
                onClick={() => void handleDelete(selected.id)}
                aria-label="Delete note"
                className="h-8 w-8 rounded-lg border border-border text-danger flex items-center justify-center cursor-pointer hover:bg-danger/10"
              >
                <Trash2 size={14} />
              </button>
            </div>
            <textarea
              value={selected.content}
              onChange={(e) => updateSelected({ content: e.target.value })}
              placeholder="Write your note…"
              className="flex-1 w-full bg-transparent p-6 text-[13px] leading-relaxed text-text-primary placeholder-text-placeholder outline-none resize-none"
            />
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-[13px] text-text-tertiary">Select or create a note</p>
          </div>
        )}
      </div>
    </div>
  );
}
