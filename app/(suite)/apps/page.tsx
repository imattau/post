"use client";

import Link from "next/link";

const SUITE_APPS = [
  { letter: "M", name: "Post", description: "Private NIP-17 & NIP-44 encrypted messaging.", color: "var(--color-brand)", route: "/mail/inbox" },
  { letter: "D", name: "Drive", description: "Encrypted files & Blossom cloud storage.", color: "var(--color-info)", route: "/drive" },
  { letter: "C", name: "Calendar", description: "Private and shared Nostr calendar events.", color: "var(--color-teal)", route: "/calendar" },
  { letter: "N", name: "Notes", description: "Fast local notes and pinned scratchpads.", color: "var(--color-warn)", route: "/notes" },
  { letter: "P", name: "Contacts", description: "Following, muted, blocked, and NIP-05 lookup.", color: "var(--color-danger)", route: "/contacts" },
  { letter: "T", name: "Tasks", description: "Personal to-dos, priorities, and due dates.", color: "var(--color-teal)", route: "/tasks" },
];

export default function AppsPage() {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-canvas p-8 lg:p-12">
      <div className="max-w-4xl">
        <h1 className="text-[28px] font-semibold text-text-primary">Nostr Suite</h1>
        <p className="text-[13px] text-text-secondary mt-1 mb-8">
          One identity across messaging, encrypted storage, scheduling, notes, contacts, and tasks.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {SUITE_APPS.map((app) => (
            <Link
              key={app.name}
              href={app.route}
              className="flex items-start gap-4 p-5 rounded-[16px] border border-border bg-sidebar hover:border-brand/60 transition-all no-underline"
            >
              <div
                className="w-11 h-11 rounded-[12px] flex items-center justify-center flex-shrink-0"
                style={{ backgroundColor: `color-mix(in srgb, ${app.color} 15%, transparent)` }}
              >
                <span className="text-[18px] font-bold" style={{ color: app.color }}>
                  {app.letter}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-text-near-white">{app.name}</p>
                <p className="text-[12px] text-text-secondary mt-1">{app.description}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
