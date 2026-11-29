# PRD — Independent Real-Time Messaging App (v1)

Status: draft. Android, Kotlin + Compose, MVVM, Room, WorkManager, FCM, WebSocket.
Original APK analysis is reference-only; no WhatsApp code/assets reused.

## v1 features (unchanged)

1. Phone-number OTP registration and login (Firebase Auth).
2. User profile: display name, about, avatar.
3. 1:1 text chat with delivery and read receipts, presence.
4. Offline outbox with retry and sync-on-reconnect.
5. Push notifications (FCM) with per-chat mute.
6. Media messages: images and files with thumbnails, upload/download.
7. Group chats (create, add/remove members, admin roles, group sender names).
8. Privacy settings: last seen, read receipts, profile photo visibility, blocked list.
9. Message ordering by server-assigned per-conversation sequence; idempotent client message IDs.

## NEW: Worldwide messaging

- W1. Users in every country can communicate with users in every other country.
- W2. No country-based restrictions on registration, discovery, or messaging.
- W3. Users can discover people internationally (search by exact phone number with country code, username/handle, or invite link). No public global directory of phone numbers.
- W4. Existing contacts (device contacts matched to registered users, or previously messaged) message directly without approval.
- W5. Non-contacts must send a message request; the first message stays pending until accepted.
- W6. Recipients accept or decline requests; declining hides the request and optionally blocks further requests.
- W7. Users can block and report unwanted accounts (report reasons: spam, harassment, scam, impersonation, other). Blocking hides chats, stops delivery, and prevents new requests.

### Acceptance criteria (worldwide)

- Registration works with any E.164 number; no geo/IP gating.
- Sending to a non-contact creates a `pending` request visible to recipient only after acceptance.
- Accept moves the conversation into the normal inbox and delivers queued messages.
- Decline/block prevents further messages; sender sees no delivery confirmation.
- Reports create a moderation record and can auto-block.
- All locale/timezone formats handled; timestamps stored in UTC.

## Non-goals (v1)

Voice/video calls, payments, status/stories, channels/newsletters, multi-device linking beyond one phone, end-to-end encryption (see design spec risk note).

## Success metrics

Registration completion, message delivery latency p95, request accept rate, report/block rate, crash-free sessions.
