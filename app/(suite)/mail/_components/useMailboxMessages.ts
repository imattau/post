import { useMessagesStore } from "@/lib/stores/messages";
import { useLabelsStore } from "@/lib/stores/labels";
import { useProfilesStore } from "@/lib/stores/profiles";
import { useComposeStore } from "@/lib/stores/compose";
import { useIdentityStore } from "@/lib/stores/identity";
import { useGroupsStore } from "@/lib/stores/groups";
import { useRelaysStore } from "@/lib/stores/relays";
import { useMemo, useEffect, useState, useRef } from "react";
import { graph, EDGE } from "@/lib/db/poly";
import type { MockMessage, MockContact } from "@/lib/mock/threads";
import type { AttachmentRef, Draft } from "@/lib/types";
import type { Message, Profile } from "@post/nostr-core";

function draftToMessage(draft: Draft): MockMessage {
  const recipientNames = draft.to.map((r) => r.name).join(", ") || "No recipient";
  return {
    id: draft.id,
    sender: {
      id: "me",
      name: recipientNames,
      npub: "",
      avatarInitials: recipientNames.slice(0, 2).toUpperCase() || "DR",
      verified: false,
    },
    recipientName: recipientNames,
    subject: draft.subject || "(no subject)",
    preview: draft.body || "Draft message",
    body: draft.body,
    createdAt: draft.updatedAt,
    read: true,
    starred: false,
    labels: [],
    attachments: draft.attachments
      .filter((upload) => upload.result)
      .map((upload) => upload.result!),
    encrypted: true,
    relayCount: draft.relayOverrides.length || 3,
    threadLength: 1,
    conversationId: draft.conversationId,
  };
}

export function useMailboxMessages(mailbox: string): {
  messages: MockMessage[];
  unreadCount: number;
} {
  const byId = useMessagesStore((s) => s.byId);
  const ids = useMessagesStore((s) => s.ids);
  const labels = useLabelsStore((s) => s.byId);
  const profiles = useProfilesStore((s) => s.byPubkey);
  const groups = useGroupsStore((s) => s.byPubkey);
  const batchFetchProfiles = useProfilesStore((s) => s.batchFetchProfiles);
  const myPubkey = useIdentityStore((s) => s.identity?.pubkey ?? null);
  const relayHealth = useRelaysStore((s) => s.healthPercent);
  const relaysConnected = useRelaysStore((s) => s.connected);

  const draftVersion = useComposeStore((s) => s.draftVersion);
  const [draftMessages, setDraftMessages] = useState<MockMessage[]>([]);

  useEffect(() => {
    if (mailbox !== "drafts") return;
    let active = true;
    (async () => {
      const drafts = await useComposeStore.getState().listDrafts();
      if (active) setDraftMessages(drafts.map(draftToMessage));
    })();
    return () => { active = false; };
  }, [mailbox, draftVersion]);

  const inflightPubkeysRef = useRef<Set<string>>(new Set());
  const lastAttemptRef = useRef<Map<string, number>>(new Map());
  const prevHealthRef = useRef<number>(0);

  useEffect(() => {
    if (!relaysConnected || ids.length === 0) return;
    if (relayHealth > prevHealthRef.current) {
      lastAttemptRef.current.clear();
    }
    prevHealthRef.current = relayHealth;

    const now = Date.now();
    const msgs = ids.map((id) => byId[id]).filter(Boolean);
    const pubkeys = msgs.flatMap((m) => [m!.pubkey, m!.recipientPubkey]);
    const unique = [...new Set(pubkeys)].filter((pk) => {
      if (!pk || profiles[pk] || inflightPubkeysRef.current.has(pk)) return false;
      const last = lastAttemptRef.current.get(pk) ?? 0;
      return now - last > 30_000;
    });
    if (unique.length === 0) return;
    for (const pk of unique) {
      inflightPubkeysRef.current.add(pk);
      lastAttemptRef.current.set(pk, now);
    }
    void batchFetchProfiles(unique).finally(() => {
      for (const pk of unique) inflightPubkeysRef.current.delete(pk);
    });
  }, [ids, byId, profiles, relaysConnected, relayHealth, batchFetchProfiles]);

  return useMemo(() => {
    if (mailbox === "drafts") {
      return { messages: draftMessages, unreadCount: draftMessages.length };
    }

    if (ids.length > 0) {
      const filtered = ids
        .map((id) => byId[id])
        .filter((m): m is NonNullable<typeof m> => m != null)
        .filter((m) => {
          const isGroupInbox = (pubkey: string) => pubkey in groups;

          switch (mailbox) {
            case "inbox":
              return !m.archived && !m.spam && m.snoozedUntil === null && (myPubkey === null || m.recipientPubkey === myPubkey || isGroupInbox(m.recipientPubkey));
            case "starred":
              return m.starred;
            case "snoozed":
              return m.snoozedUntil !== null && m.snoozedUntil > Date.now();
            case "archive":
              return m.archived;
            case "spam":
              return m.spam;
            case "sent":
              return m.mailbox === "sent" && (myPubkey === null || m.pubkey === myPubkey);
            default:
              return true;
          }
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      const asMock = filtered.map((m) => realToMock(m, labels, profiles, myPubkey, groups));
      return {
        messages: asMock,
        unreadCount: filtered.filter((m) => !m.read).length,
      };
    }

    return { messages: [], unreadCount: 0 };
  }, [byId, ids, labels, mailbox, profiles, groups, draftMessages, myPubkey]);
}

export function realToMock(
  real: Message,
  labels: Record<string, { name: string }> = {},
  profiles: Record<string, Profile> = {},
  myPubkey: string | null = null,
  groups: Record<string, { members: Array<unknown> }> = useGroupsStore.getState().byPubkey
): MockMessage {
  const isSent = myPubkey !== null && real.pubkey === myPubkey;
  const targetPubkey = isSent ? (real.recipientPubkey ?? real.pubkey) : real.pubkey;
  const isGroupTarget = !!(targetPubkey in groups);
  const groupData = isGroupTarget ? groups[targetPubkey] : null;
  const profile = isGroupTarget ? null : profiles[targetPubkey];
  const displayName = isGroupTarget
    ? `Group (${groupData?.members.length ?? 0})`
    : profile?.name || profile?.displayName || targetPubkey?.slice(0, 8) || "Unknown";
  const initials = isGroupTarget
    ? "GR"
    : profile?.name
      ? profile.name.slice(0, 2).toUpperCase()
      : targetPubkey?.slice(0, 2).toUpperCase() ?? "??";

  const contact: MockContact = {
    id: targetPubkey,
    name: displayName,
    npub: targetPubkey ? `${targetPubkey.slice(0, 10)}…` : "Unknown…",
    avatarInitials: initials,
    verified: profile?.nip05 ? true : false,
  };

  const recipientName = isSent ? displayName : "me";

  return {
    id: real.id,
    sender: contact,
    recipientName,
    subject: real.subject || "(no subject)",
    preview: real.preview || real.content?.slice(0, 120) || "",
    body: real.content,
    createdAt: real.createdAt,
    read: real.read,
    starred: real.starred,
    archived: real.archived,
    spam: real.spam,
    labels: graph.getEdgeTargets(real.id, EDGE.HAS_LABEL).map((id) => labels[id]?.name ?? id),
    attachments: real.attachments ?? [],
    encrypted: real.isEncrypted ?? true,
    isGiftWrapped: real.isGiftWrapped,
    relayCount: real.relayUrls?.length ?? 3,
    threadLength: 1,
    deliveryStatus: real.deliveryStatus,
    conversationId: graph.getEdgeTargets(real.id, EDGE.PART_OF)[0] ?? null,
    replyTo: graph.getEdgeTargets(real.id, EDGE.REPLIES_TO)[0] ?? null,
    kind: real.kind,
    pubkey: real.pubkey,
    recipientPubkey: real.recipientPubkey,
    tags: real.tags,
    snoozedUntil: real.snoozedUntil,
    mailbox: real.mailbox,
    relayUrls: real.relayUrls,
  };
}
