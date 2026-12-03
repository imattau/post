"use client";

import { useState } from "react";
import Link from "next/link";
import Avatar from "./Avatar";
import IdentityDialog from "./IdentityDialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@base-ui/react/progress";
import { Folder, Clock, Star, Share2, CloudOff, Paperclip, Trash2, Plus, ChevronDown } from "lucide-react";
import type { DriveScreen } from "@/lib/types";
import type { Identity } from "@post/nostr-core";
import { formatSize } from "@/lib/utils";

interface DriveSidebarProps {
  screen: DriveScreen;
  storagePercent: number;
  totalBytes: number;
  totalEncrypted: number;
  totalOffline: number;
  blossomUrl: string;
  editingBlossomUrl: boolean;
  blossomUrlInput: string;
  onBlossomUrlInputChange: (val: string) => void;
  onStartEditBlossom: () => void;
  onSaveBlossom: () => void;
  onCancelEditBlossom: () => void;
  onBlossomKeyDown: (e: React.KeyboardEvent) => void;
  onChooseFiles: () => void;
  identity: Identity | null;
}

const NAV_ITEMS: Array<{ icon: React.ReactNode; label: string; screen?: DriveScreen; href: string }> = [
  { icon: <Folder size={15} />, label: "My files", screen: "my-files", href: "/drive" },
  { icon: <Clock size={15} />, label: "Recent", screen: "recent", href: "/drive/recent" },
  { icon: <Star size={15} />, label: "Starred", screen: "starred", href: "/drive/starred" },
  { icon: <Share2 size={15} />, label: "Shared", screen: "shared", href: "/drive/shared" },
  { icon: <CloudOff size={15} />, label: "Offline", screen: "offline", href: "/drive/offline" },
  { icon: <Paperclip size={15} />, label: "From Post", screen: "from-post", href: "/drive/from-post" },
  { icon: <Trash2 size={15} />, label: "Trash", screen: "trash", href: "/drive/trash" },
];

const storageLimit = 30 * 1024 * 1024 * 1024;

export default function DriveSidebar({
  screen,
  storagePercent,
  totalBytes,
  totalEncrypted,
  totalOffline,
  blossomUrl,
  editingBlossomUrl,
  blossomUrlInput,
  onBlossomUrlInputChange,
  onStartEditBlossom,
  onSaveBlossom,
  onCancelEditBlossom,
  onBlossomKeyDown,
  onChooseFiles,
  identity,
}: DriveSidebarProps) {
  const [identityOpen, setIdentityOpen] = useState(false);
  return (
    <aside className="flex min-h-0 min-w-0 flex-col overflow-y-auto bg-sidebar px-4 lg:px-6 pt-[25px] pb-4">
      <div>
        <h1 className="text-[22px] font-semibold text-text-near-white">Drive</h1>
        <p className="mt-[5px] text-[11px] text-text-secondary">Files across your Nostr identity</p>
      </div>

      <Button
        onClick={onChooseFiles}
        className="mt-[24px] h-12 w-full gap-[15px] rounded-pill pl-4 text-left text-[14px] font-semibold"
      >
        <Plus size={21} />
        New
        <span className="ml-auto pr-4"><ChevronDown size={13} /></span>
      </Button>

      <nav className="mt-6 flex flex-col gap-[6px]">
        {NAV_ITEMS.map((item) => {
          const isActive = item.screen === screen;
          return (
            <Link
              key={item.label}
              href={item.href}
              className={`flex h-[38px] w-full items-center gap-3 rounded-[10px] pl-4 pr-3 text-left transition-all duration-150 ${
                isActive ? "bg-surface-active text-white" : "text-text-secondary hover:text-text-near-white"
              }`}
            >
              <span className={isActive ? "text-brand-light" : "text-text-secondary"}>{item.icon}</span>
              <span className="text-[13px] font-medium">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="mt-[30px]">
        <p className="text-[10px] font-semibold tracking-wider text-text-tertiary">STORAGE</p>
        <div className="mt-[14px] flex items-center gap-2 justify-between">
          <Progress.Root value={Number.isFinite(storagePercent) ? storagePercent : 0} className="h-[8px] flex-1 rounded-progress bg-pill-subtle">
            <Progress.Track>
              <Progress.Indicator className="h-full rounded-progress bg-brand transition-all" />
            </Progress.Track>
          </Progress.Root>
          <span className="text-[11px] text-text-tertiary">{Number.isFinite(storagePercent) ? storagePercent : 0}%</span>
        </div>
        <div className="mt-[8px] flex items-center justify-between">
          <span className="text-[11px] text-text-secondary">{formatSize(totalBytes || 0)} of {formatSize(storageLimit)}</span>
        </div>
      </div>

      <div className="mt-[44px] rounded-pill border border-border bg-dock p-4">
        <p className="text-[12px] font-semibold text-text-near-white">Storage network</p>
        <div className="mt-3 flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${blossomUrl ? "bg-ok" : "bg-danger"}`} />
          <span className="text-[11px] text-text-secondary">
            {blossomUrl ? "Blossom connected" : "No Blossom server"}
          </span>
        </div>
        <div className="mt-3">
          {editingBlossomUrl ? (
            <div className="flex items-center gap-2">
              <input
                value={blossomUrlInput ?? ""}
                onChange={(e) => onBlossomUrlInputChange(e.target.value)}
                onKeyDown={onBlossomKeyDown}
                placeholder="https://blossom.example.com"
                autoFocus
                className="h-7 flex-1 rounded-pill border border-border bg-sidebar px-3 text-[10px] text-text-primary outline-none placeholder:text-text-placeholder"
              />
              <Button variant="ghost" size="sm" onClick={onSaveBlossom} className="text-brand-light">Save</Button>
            </div>
          ) : (
            <Button variant="ghost" size="sm" onClick={onStartEditBlossom} className="text-brand-light">
              {blossomUrl ? blossomUrl : "Configure Blossom server"}
            </Button>
          )}
        </div>
        <div className="mt-4 space-y-3 text-[10px]">
          <div className="flex items-center justify-between text-text-tertiary">
            <span>Blossom</span>
            <span className="text-text-near-white">{formatSize(totalBytes)}</span>
          </div>
          <div className="flex items-center justify-between text-text-tertiary">
            <span>Encrypted files</span>
            <span className="text-text-near-white">{totalEncrypted} files</span>
          </div>
          <div className="flex items-center justify-between text-text-tertiary">
            <span>Offline cache</span>
            <span className="text-text-near-white">{totalOffline} files</span>
          </div>
        </div>
      </div>

      <div className="mt-auto pt-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIdentityOpen(true)}
          aria-label="Identity"
          className="relative h-9 w-9 rounded-full p-0"
        >
          <Avatar initials={identity?.profile?.displayName?.slice(0, 2).toUpperCase() ?? identity?.profile?.name?.slice(0, 2).toUpperCase() ?? identity?.pubkey?.slice(0, 2).toUpperCase() ?? "?"} size={36} />
          <span className="absolute bottom-0 right-0 h-2 w-2 rounded-full border-[1.5px] border-dock bg-ok" />
        </Button>
      </div>
      {identityOpen && <IdentityDialog onClose={() => setIdentityOpen(false)} />}
    </aside>
  );
}
