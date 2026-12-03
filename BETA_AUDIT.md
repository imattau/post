# Post Suite — Beta Audit & Issue Tracker

Audited against live running app (`http://localhost:1420`, Chromium headless via Playwright + Tauri desktop) on 2026-12-04.

## Route & Viewport Audit
All 25 routes (`/`, `/login*`, `/mail/*`, `/drive`, `/calendar/*`, `/contacts`, `/settings`, `/coming-soon`) rendered with **0 page errors**, **0 failed HTTP requests**, and **no horizontal overflow** at `1440×900` or `900×600`.

## Issues Found & Resolved

### 1. Drive Storage Bar shows `NaN%`
- **Location**: `app/(suite)/drive/_components/DriveWorkspace.tsx`, `components/DriveSidebar.tsx`
- **Fix**: Guarded `sizeBytes`, `totalBytes`, and `storagePercent` with `Number.isFinite(...)` checks.
- **Status**: Resolved (`DRIVE_HAS_NAN false`)

### 2. Mail Relay Counter shows `0/0 relays` during boot
- **Location**: `lib/stores/relays.ts`
- **Fix**: Pre-populated `statuses` from configured `relays` in `connect()` before `connectAll()` finishes.
- **Status**: Resolved (`HAS_0_0_RELAYS false`)

### 3. Calendar `/calendar/events/[eventId]` 500 error under `output: "export"`
- **Location**: `app/(suite)/calendar/page.tsx`, `app/(suite)/calendar/_components/CalendarWorkspace.tsx`, `app/(suite)/calendar/new/page.tsx`, `app/(suite)/calendar/week/page.tsx`, `app/(suite)/calendar/agenda/page.tsx`
- **Fix**: Added `?event=<id>` query-param selection in `CalendarWorkspace` (wrapped in `<Suspense>` in `calendar/page.tsx`), added `placeholder="Event title"` on `/calendar/new`, and routed event creation/navigation to `/calendar?event=<id>`.
- **Status**: Resolved (`EVENT_SELECTED true`, `FAILED_REQUESTS []`)

### 4. Contacts missing "Add contact" flow
- **Location**: `app/(suite)/contacts/page.tsx`, `lib/stores/contacts.ts`
- **Fix**: Added `addContact(input)` (resolving `npub`, hex pubkey, or NIP-05 via `parseRecipientEntry`, persisting to `poly.ts`, and enriching profile metadata in the background) plus an `"Add contact"` bar on `/contacts`.
- **Status**: Resolved (`CONTACTS_ADDED true`)

### 5. Settings → Sessions was a placeholder
- **Location**: `app/(suite)/settings/page.tsx`
- **Fix**: Implemented `SessionsContent` showing active auth method, `npub`, connected relays with latency, and `"Disconnect session"` action.
- **Status**: Resolved (`SETTINGS_SESSIONS_REAL true`)

### 6. Silent failures when `identity.nsec` is absent (NIP-46 / NIP-07)
- **Location**: `components/ComposeModal.tsx`, `components/AttachmentCard.tsx`
- **Fix**: Added explicit `toast.error(...)` feedback when attempting encrypted attachment upload/preview without a local `nsec`.
- **Status**: Resolved

### 7. Static export build (`next build`) & persistence
- **Location**: `lib/db/indexeddb-adapter.ts`, `lib/db/poly.ts`, `next.config.ts`
- **Verification**: `tsc --noEmit`, `vitest run` (23/23 files, 229/229 tests), `next build` (37/37 static pages exported), and live Playwright verification (`PAGE_ERRORS []`, `FAILED_REQUESTS []`) all passed.

### 8. Drive search/filter crash (`Cannot read properties of undefined (reading 'join')`)
- **Location**: `lib/stores/drive.ts`
- **Fix**: Guarded `file.tags` and `graph.getEdgeTargets(...)` with `?? []` before calling `.join(" ")`.
- **Status**: Resolved

### 9. Contacts `MenuTrigger` Base UI `nativeButton` console error
- **Location**: `components/ui/menu.tsx`
- **Fix**: Removed `nativeButton={false}` on `MenuTrigger` so Base UI uses native `<button>` semantics cleanly.
- **Status**: Resolved

### 10. Calendar `EventDetailsPanel` hidden when `eventCalendarIds` entry missing
- **Location**: `app/(suite)/calendar/_components/CalendarWorkspace.tsx`
- **Fix**: Added fallback to `calendars[0]` / default calendar for `selectedEventCalendar` so `EventDetailsPanel` always renders for any selected event.
- **Status**: Resolved
