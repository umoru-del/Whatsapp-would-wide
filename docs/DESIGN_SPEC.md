# Initial App Design Specification

## Screen inventory

| # | Screen | Purpose / key elements |
|---|--------|------------------------|
| S1 | Splash / Auth check | Route to onboarding or main; no input |
| S2 | Phone entry | Country picker + E.164 number, terms consent |
| S3 | OTP verify | 6-digit code, resend timer, change number |
| S4 | Profile setup | Display name (required), about, avatar (optional), handle |
| S5 | Home (Chats) | Conversation list, search, FAB (new chat), tabs: Chats / Requests (badge) |
| S6 | Discover | Search field (phone/username/invite link), results, "Message" action |
| S7 | Message requests | Pending list, per-item Accept / Decline / Block+Report |
| S8 | Chat | Header (name, presence, menu), message list, composer (text/attach), receipts, typing |
| S9 | Chat info | Members, media, mute, block, report, leave (groups) |
| S10 | New chat | Pick contact / enter number / create group |
| S11 | Group create | Name, avatar, member picker, admin assignment |
| S12 | Contacts | Device-matched + app contacts, invite, sync toggle |
| S13 | Notifications settings | Global toggle, per-chat mute, request alerts |
| S14 | Privacy & security | Last seen, read receipts, profile photo, requests policy, blocked list, sessions |
| S15 | Blocked accounts | List, unblock |
| S16 | Report flow | Reason picker, optional details, submit (auto-block option) |
| S17 | Settings | Profile, account, privacy, notifications, about/logout |

## Navigation (single-activity, Compose Navigation)

- Auth graph: S1 → (new) S2 → S3 → S4 → Home; (returning) S1 → Home.
- Bottom bar: **Chats (S5)** · **Discover (S6)** · **Contacts (S12)** · **Settings (S17)**.
- S5 tabs: Chats | Requests (S7); tapping a request opens a preview chat that becomes normal after accept.
- S5 → S8 (conversation); S5 FAB → S10; S10 → S8 or S11; S6 result → S8 (if contact) or request-composer → pending state in S8.
- S8 top bar → S9; S9 → S16, S15, or group management.
- S17 → S14 → S15; S17 → S13; S17 → S4 (edit).
- Deep links: invite link → S6; chat notification → S8; request notification → S7.
- Back stack: Home is root; auth screens cleared after login; chat always returns to its list.

## Message request / block state machine

- Conversation state: `local | contact | request_pending | request_accepted | declined | blocked`.
- Send to unknown user → `request_pending`; message stored, delivered only on accept (server holds payload).
- Accept → `request_accepted`, queued messages delivered, chat appears in Chats.
- Decline → `declined`; sender receives no read/delivery; further messages rejected.
- Block → `blocked`; hides chat, rejects inbound, prevents requests; report optionally filed.
- Unblock restores contact-only messaging (no auto re-request).

## Data model (v1)

- User(id, phoneHash, handle, displayName, about, avatarUrl, lastSeenPolicy)
- Contact(userId, matchedFromDevice, displayNameLocal)
- Conversation(id, type 1:1|group, state, lastSeq, muted, createdAt)
- Participant(conversationId, userId, role member|admin, joinedAt)
- Message(id, clientId unique, conversationId, seq, senderId, type, body, mediaRef, state sent|delivered|read, createdAt)
- Request(id, fromUser, toUser, conversationId, state pending|accepted|declined)
- Block(ownerId, blockedUserId, reason, createdAt)
- Report(id, reporterId, reportedUserId, reason, details, createdAt)

## Security / privacy notes

- Phone numbers never exposed in public search; search requires exact match, rate-limited.
- Server enforces block/request checks (client checks are UX only).
- TLS everywhere; tokens short-lived; media via signed URLs.
- **Risk:** v1 has no E2EE — document explicitly; plan Signal-style E2EE as v2 (affects group fan-out design).
