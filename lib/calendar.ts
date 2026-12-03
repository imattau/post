import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  addDays,
  isSameDay,
  isSameMonth,
  differenceInCalendarDays,
  eachWeekOfInterval,
  eachDayOfInterval,
  format,
} from "date-fns";
import { SHORT_DATE } from "@/lib/utils";
import type { CalendarEvent } from "@/lib/types";
import { finalizeEvent } from "nostr-tools/pure";
import { decode } from "nostr-tools/nip19";
import { subscribeAccumulate } from "@post/nostr-core";
import type { RelayPool } from "@post/nostr-core";

export function buildMonthGrid(month: Date, weekStartsOn: number = 1): Date[][] {
  const first = startOfMonth(month);
  const last = endOfMonth(month);
  const gridStart = startOfWeek(first, { weekStartsOn: weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6 });
  const gridEnd = endOfWeek(addDays(last, 6), { weekStartsOn: weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6 });
  return eachWeekOfInterval({ start: gridStart, end: gridEnd }, { weekStartsOn: weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6 })
    .map((weekStart) => eachDayOfInterval({ start: weekStart, end: addDays(weekStart, 6) }));
}

export function monthLabel(date: Date): string {
  return format(date, "MMMM yyyy");
}

export function shortMonthLabel(date: Date): string {
  return format(date, SHORT_DATE);
}

export function weekdayLabel(date: Date): string {
  return format(date, "EEE");
}

export function formatTimeRange(startAt: number, endAt: number): string {
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) return "";
  return `${format(new Date(startAt), "h:mm a")} to ${format(new Date(endAt), "h:mm a")}`;
}

export function formatMonthDay(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  return format(date, SHORT_DATE);
}

export function formatLongDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  return format(date, "EEEE, MMMM d");
}

export function getEventSpanDays(event: Pick<CalendarEvent, "startAt" | "endAt">): number {
  return Math.max(1, differenceInCalendarDays(event.endAt, event.startAt) + 1);
}

export function getWeekEventSpan(
  event: Pick<CalendarEvent, "startAt" | "endAt">,
  weekStart: Date,
  weekEnd: Date,
): { startColumn: number; span: number } | null {
  const eventStart = new Date(event.startAt);
  const eventEnd = new Date(event.endAt);
  const clippedStart = eventStart > weekStart ? eventStart : weekStart;
  const clippedEnd = eventEnd < weekEnd ? eventEnd : weekEnd;
  if (clippedEnd < weekStart || clippedStart > weekEnd) {
    return null;
  }
  const startColumn = Math.max(0, differenceInCalendarDays(clippedStart, weekStart));
  const span = Math.max(1, differenceInCalendarDays(clippedEnd, clippedStart) + 1);
  return { startColumn, span };
}

export function startOfWeekMonday(date: Date): Date {
  return startOfWeek(date, { weekStartsOn: 1 });
}

export function weekStartFromSetting(setting: string | undefined): number {
  if (setting === "sunday") return 0;
  if (setting === "saturday") return 6;
  return 1;
}

export async function publishCalendarEvent(
  event: CalendarEvent,
  calendarId: string,
  identity: { nsec: string | null; pubkey: string },
  pool: { publish: (evt: any) => Promise<Map<string, boolean>> },
): Promise<Map<string, boolean>> {
  const tags: string[][] = [
    ["d", event.id],
    ["title", event.title],
    ["start", String(Math.floor(event.startAt / 1000))],
    ["end", String(Math.floor(event.endAt / 1000))],
    ["calendar", calendarId],
    ["client", "Post"],
  ];
  if (event.location) tags.push(["location", event.location]);
  if (event.guests) {
    for (const guest of event.guests) {
      tags.push(["p", guest.id]);
    }
  }

  const eventTemplate = {
    kind: event.allDay ? 31922 : 31923,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: event.description ?? "",
  };

  if (identity.nsec) {
    const decoded = decode(identity.nsec);
    if (decoded.type !== "nsec") throw new Error("Cannot sign calendar event");
    const signed = finalizeEvent(eventTemplate, decoded.data);
    return pool.publish(signed);
  }

  const { useIdentityStore } = await import("@/lib/stores/identity");
  const signer = useIdentityStore.getState().getSigner();
  if (!signer) throw new Error("Cannot sign calendar event");
  const sig = await signer.signEvent(eventTemplate);
  return pool.publish({ ...eventTemplate, ...sig, pubkey: identity.pubkey });
}

export async function deleteCalendarEvent(
  eventId: string,
  identity: { nsec: string | null; pubkey: string },
  pool: { publish: (evt: any) => Promise<Map<string, boolean>> },
): Promise<Map<string, boolean>> {
  const eventTemplate = {
    kind: 5,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["e", eventId]],
    content: "",
  };

  if (identity.nsec) {
    const decoded = decode(identity.nsec);
    if (decoded.type !== "nsec") throw new Error("Cannot sign deletion");
    const signed = finalizeEvent(eventTemplate, decoded.data);
    return pool.publish(signed);
  }

  const { useIdentityStore } = await import("@/lib/stores/identity");
  const signer = useIdentityStore.getState().getSigner();
  if (!signer) throw new Error("Cannot sign deletion");
  const sig = await signer.signEvent(eventTemplate);
  return pool.publish({ ...eventTemplate, ...sig, pubkey: identity.pubkey });
}

export function parseCalendarEventFromNostr(event: {
  id: string;
  kind: number;
  pubkey: string;
  content: string;
  tags: string[][];
  created_at: number;
}): CalendarEvent | null {
  const tagMap = new Map<string, string[]>();
  for (const [key, ...values] of event.tags) {
    if (values.length > 0) {
      tagMap.set(key, values);
    }
  }

  const title = tagMap.get("title")?.[0];
  const startTag = tagMap.get("start")?.[0];
  const endTag = tagMap.get("end")?.[0];

  if (!title || !startTag || !endTag) return null;

  const startAt = parseInt(startTag, 10) * 1000;
  const endAt = parseInt(endTag, 10) * 1000;
  if (isNaN(startAt) || isNaN(endAt)) return null;

  const guestPubkeys = event.tags.filter((t) => t[0] === "p" && typeof t[1] === "string" && t[1].length > 0).map((t) => t[1]);
  const location = tagMap.get("location")?.[0];

  return {
    id: event.id,
    title,
    startAt,
    endAt,
    allDay: event.kind === 31922,
    location,
    description: event.content || undefined,
    guests: guestPubkeys.length > 0
      ? guestPubkeys.map((pubkey) => ({
          id: pubkey,
          initials: pubkey.slice(0, 2).toUpperCase(),
          name: pubkey.slice(0, 8),
          accepted: false,
        }))
      : undefined,
  };
}

export function getNostrCalendarId(tags: string[][]): string {
  return tags.find((t) => t[0] === "calendar")?.[1] ?? "personal";
}

export async function syncCalendarFromRelays(
  pool: RelayPool,
  pubkey: string,
  existingEventIds: Set<string>,
): Promise<{ event: CalendarEvent; calendarId: string }[]> {
  const newEvents: { event: CalendarEvent; calendarId: string }[] = [];

  const rawEvents = await subscribeAccumulate<{
    id: string;
    kind: number;
    pubkey: string;
    content: string;
    tags: string[][];
    created_at: number;
  }>(
    pool,
    [
      { kinds: [31922, 31923], authors: [pubkey], limit: 200 },
    ],
    (event, acc) => {
      acc.push({
        id: event.id,
        kind: event.kind,
        pubkey: event.pubkey,
        content: event.content,
        tags: event.tags,
        created_at: event.created_at,
      });
    },
    5000,
  );

  for (const raw of rawEvents) {
    if (existingEventIds.has(raw.id)) continue;
    const parsed = parseCalendarEventFromNostr(raw);
    if (parsed) {
      newEvents.push({ event: parsed, calendarId: getNostrCalendarId(raw.tags) });
    }
  }

  return newEvents;
}

export { addDays, isSameDay, isSameMonth };
