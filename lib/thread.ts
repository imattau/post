import type { Message } from "@post/nostr-core";
import { graph, EDGE } from "@/lib/db/poly";

export function normalizeThreadSubject(subject?: string | null): string {
  if (!subject || subject === "(no subject)") return "";
  return subject.replace(/^(re|fwd):\s*/i, "").trim().toLowerCase();
}

function getReplyParentId(id: string, msg?: { replyTo?: string | null; tags?: string[][] }): string | null {
  const edgeTarget = graph.getEdgeTargets(id, EDGE.REPLIES_TO)[0];
  if (edgeTarget) return edgeTarget;
  if (msg?.replyTo) return msg.replyTo;
  const eTag = msg?.tags?.find((t) => t[0] === "e")?.[1];
  return eTag ?? null;
}

export function getThreadKey(
  id: string,
  byId: Record<string, { id: string; pubkey?: string; recipientPubkey?: string; subject?: string; content?: string; preview?: string; body?: string; conversationId?: string | null; replyTo?: string | null; tags?: string[][] }>,
  myPubkey: string | null = null,
): string {
  const msg = byId[id];
  const convId = msg?.conversationId ?? graph.getEdgeTargets(id, EDGE.PART_OF)[0];
  if (convId) return `conv:${convId}`;

  // Walk up REPLIES_TO chain to find root message ID
  let root = id;
  const visited = new Set<string>([id]);
  while (true) {
    const parentId = getReplyParentId(root, byId[root]);
    if (!parentId || visited.has(parentId) || !byId[parentId]) break;
    visited.add(parentId);
    root = parentId;
  }
  if (root !== id || getReplyParentId(id, msg)) {
    return `reply:${root}`;
  }

  const peer =
    myPubkey && msg?.pubkey === myPubkey
      ? (msg.recipientPubkey ?? msg.pubkey ?? "")
      : (msg?.pubkey ?? msg?.recipientPubkey ?? "");
  const hasSubjectTag = msg?.tags?.some((t) => t[0] === "subject" && Boolean(t[1]));
  const bodyText = msg?.content ?? msg?.body ?? msg?.preview ?? "";
  const firstLine = bodyText.split("\n").find(Boolean)?.slice(0, 80) ?? "";
  const isAutoSubject = !hasSubjectTag && (!msg?.subject || msg.subject === "(no subject)" || msg.subject === firstLine);
  const subj = isAutoSubject ? "" : normalizeThreadSubject(msg?.subject);
  return `peer:${peer}:${subj}`;
}

export function getThreadMessages(
  messageId: string,
  byId: Record<string, Message>,
  myPubkey: string | null = null,
): Message[] {
  const current = byId[messageId];
  if (!current) return [];

  const targetKey = getThreadKey(messageId, byId, myPubkey);
  const thread: Message[] = [];
  for (const id of Object.keys(byId)) {
    if (id === messageId) continue;
    if (getThreadKey(id, byId, myPubkey) === targetKey) {
      thread.push(byId[id]);
    }
  }
  if (thread.length > 0) {
    return thread.sort((a, b) => a.createdAt - b.createdAt);
  }

  const ancestors = graph.walkAncestors(messageId, EDGE.REPLIES_TO) as unknown as Array<{ id: string; data?: Message }>;
  const seen = new Set<string>([messageId]);
  const resolved: Message[] = [];
  for (const node of ancestors) {
    const msg = (node?.data && "pubkey" in node.data ? node.data : byId[node?.id]) as Message | undefined;
    if (!msg || !msg.id || seen.has(msg.id)) continue;
    seen.add(msg.id);
    resolved.push(msg);
  }
  return resolved.sort((a, b) => a.createdAt - b.createdAt);
}
