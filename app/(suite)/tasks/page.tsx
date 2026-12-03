"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { putNode, getNodes, deleteNode } from "@/lib/db/poly";
import { publishAppDataItem, deleteAppDataItem, syncAppDataItems } from "@/lib/nostr-app-data";
import { generateId } from "@/lib/utils";
import EmptyState from "@/components/EmptyState";

type TaskPriority = "low" | "medium" | "high";
type TaskTab = "all" | "active" | "completed";

interface TaskItem {
  id: string;
  title: string;
  done: boolean;
  priority: TaskPriority;
  dueDate: string;
  createdAt: number;
}

export default function TasksPage() {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [tab, setTab] = useState<TaskTab>("all");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [dueDate, setDueDate] = useState("");

  useEffect(() => {
    let active = true;
    getNodes<TaskItem>("task").then((loaded) => {
      if (!active) return;
      const sorted = [...loaded].sort((a, b) => Number(a.done) - Number(b.done) || b.createdAt - a.createdAt);
      setTasks(sorted);

      void syncAppDataItems<TaskItem>("task").then(async (remote) => {
        if (!active || remote.length === 0) return;
        const merged = new Map(sorted.map((t) => [t.id, t]));
        let changed = false;
        for (const r of remote) {
          if (!merged.has(r.id)) {
            merged.set(r.id, r);
            changed = true;
            await putNode("task", r.id, r as unknown as Record<string, unknown>, r.title);
          }
        }
        if (changed && active) {
          setTasks(Array.from(merged.values()));
        }
      });
    });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    return tasks
      .filter((t) => {
        if (tab === "active") return !t.done;
        if (tab === "completed") return t.done;
        return true;
      })
      .sort((a, b) => Number(a.done) - Number(b.done) || b.createdAt - a.createdAt);
  }, [tasks, tab]);

  const handleAdd = async () => {
    if (!title.trim()) return;
    const item: TaskItem = {
      id: generateId(),
      title: title.trim(),
      done: false,
      priority,
      dueDate,
      createdAt: Date.now(),
    };
    setTasks((prev) => [item, ...prev]);
    setTitle("");
    setDueDate("");
    await putNode("task", item.id, item as unknown as Record<string, unknown>, item.title);
    void publishAppDataItem("task", item);
  };

  const handleToggle = async (item: TaskItem) => {
    const updated = { ...item, done: !item.done };
    setTasks((prev) => prev.map((t) => (t.id === item.id ? updated : t)));
    await putNode("task", updated.id, updated as unknown as Record<string, unknown>, updated.title);
    void publishAppDataItem("task", updated);
  };

  const handleDelete = async (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    await deleteNode(id);
    void deleteAppDataItem("task", id);
  };

  const activeCount = tasks.filter((t) => !t.done).length;
  const completedCount = tasks.filter((t) => t.done).length;

  return (
    <div className="flex-1 min-h-0 min-w-0 grid grid-cols-[200px_minmax(0,1fr)] lg:grid-cols-[220px_minmax(0,1fr)] divide-x divide-border">
      <aside className="bg-sidebar flex flex-col px-4 pt-[25px] pb-4">
        <h1 className="text-[22px] font-semibold text-text-near-white">Tasks</h1>
        <p className="mt-1 text-[11px] text-text-secondary">Personal to-dos & follow-ups</p>

        <nav className="mt-6 flex flex-col gap-1.5">
          {(
            [
              { id: "all", label: `All (${tasks.length})` },
              { id: "active", label: `Active (${activeCount})` },
              { id: "completed", label: `Completed (${completedCount})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`h-9 px-3 rounded-[10px] text-left text-[13px] font-medium cursor-pointer transition-all ${
                tab === item.id
                  ? "bg-surface-active text-white"
                  : "text-text-secondary hover:text-text-near-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      <main className="bg-canvas overflow-y-auto p-6 lg:p-8">
        <div className="max-w-3xl">
          <h2 className="text-[24px] font-semibold text-text-primary">
            {tab === "all" ? "All tasks" : tab === "active" ? "Active tasks" : "Completed tasks"}
          </h2>
          <p className="text-[11px] text-text-tertiary mt-1 mb-6">Stored locally and indexed for your Nostr Suite workspace.</p>

          <div className="flex flex-wrap items-center gap-2 mb-6">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void handleAdd(); }}
              placeholder="Add a task…"
              className="flex-1 min-w-[200px] h-10 px-4 rounded-pill bg-sidebar border border-border text-[13px] text-text-primary placeholder-text-placeholder outline-none"
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as TaskPriority)}
              aria-label="Priority"
              className="h-10 px-3 rounded-pill bg-sidebar border border-border text-[12px] text-text-secondary outline-none"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-label="Due date"
              className="h-10 px-3 rounded-pill bg-sidebar border border-border text-[12px] text-text-secondary outline-none"
            />
            <button
              onClick={() => void handleAdd()}
              disabled={!title.trim()}
              className="h-10 px-4 rounded-pill bg-brand text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus size={14} />
              Add task
            </button>
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              title="No tasks here"
              description="Add a task above to track follow-ups and action items."
            />
          ) : (
            <div className="space-y-2">
              {filtered.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center gap-3 px-4 py-3 rounded-pill border border-border bg-sidebar"
                >
                  <button
                    onClick={() => void handleToggle(task)}
                    aria-label={task.done ? "Mark incomplete" : "Mark complete"}
                    className={`w-5 h-5 rounded-full border flex items-center justify-center flex-shrink-0 cursor-pointer transition-all ${
                      task.done
                        ? "bg-ok border-ok text-white"
                        : "border-border hover:border-brand"
                    }`}
                  >
                    {task.done && <Check size={12} />}
                  </button>
                  <span
                    className={`flex-1 text-[13px] ${
                      task.done ? "line-through text-text-tertiary" : "text-text-near-white"
                    }`}
                  >
                    {task.title}
                  </span>
                  {task.dueDate && (
                    <span className="text-[11px] text-text-tertiary">{task.dueDate}</span>
                  )}
                  <span
                    className={`px-2.5 py-0.5 rounded-pill text-[10px] font-medium border ${
                      task.priority === "high"
                        ? "border-danger/40 text-danger"
                        : task.priority === "medium"
                          ? "border-warn/40 text-warn"
                          : "border-border text-text-tertiary"
                    }`}
                  >
                    {task.priority}
                  </span>
                  <button
                    onClick={() => void handleDelete(task.id)}
                    aria-label="Delete task"
                    className="text-text-tertiary hover:text-danger cursor-pointer p-1"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
