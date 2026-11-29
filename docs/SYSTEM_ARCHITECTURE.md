# Independent System Architecture Proposal (v1)

Constraints: no Matrix as the messaging platform; low cost; local development and testing first; worldwide messaging; E2EE; message requests; groups; blocking/reporting; multi-device. No code, servers, or purchases created here. Prices are approximate and must be verified at signup.

## 1. Android application architecture

- Kotlin, Jetpack Compose, single Activity, MVVM + coroutines/Flow; Hilt DI.
- Layers: `ui` (Compose screens) → `domain` (use cases) → `data` (Room, network, crypto) → `platform` (Keystore, FCM, WorkManager).
- Room stores decrypted messages locally (SQLCipher), plaintext only on device. UI observes Room; never calls network directly.
- Foreground `ConnectionService` owns the WebSocket; `OutboxWorker` (WorkManager) retries sends; `SyncWorker` reconciles on reconnect.
- Crypto module wraps libsignal; keys in Android Keystore; no crypto logic in UI/domain layers.
- Modules: `app`, `core-crypto`, `core-network`, `core-database`, `feature-chat`, `feature-contacts`, `feature-requests`, `feature-settings`.

## 2. Independent backend architecture

Single deployable service + managed dependencies (keeps ops and cost low):

- **API/WebSocket server** (stateless, horizontally scalable later).
- **PostgreSQL** — users, devices, conversations, ciphertext envelopes, requests, blocks, reports.
- **Redis** — presence, rate limiting, short-lived queues, pub/sub fan-out across server instances.
- **Object storage** (S3-compatible) — encrypted media blobs.
- **Push worker** — FCM sender (can run in-process initially).
- **Moderation/abuse jobs** — background worker.

Deployment: Docker Compose on one VPS for dev/early launch (server + Postgres + Redis + MinIO). Split services only when load demands.

## 3. Backend language and framework

**Recommendation: Kotlin + Ktor.** Reasons: same language as Android (shared DTOs/serialization, one skill set), first-class coroutines and WebSocket support, small team velocity, good PostgreSQL/Redis clients. Alternatives: Go (lowest memory, single binary — better on tiny VPS) and Node/TypeScript (fastest prototyping). Choose Go only if the VPS footprint becomes the deciding factor; choose Kotlin if one-language productivity matters more (recommended for a beginner-led team).

## 4. Database schema and storage design

Core tables (all timestamps UTC, UUID/ULID IDs):

- `users(id, phone_hash, phone_enc, handle, display_name, about, avatar_media_id, created_at, status)`
- `devices(id, user_id, name, platform, identity_key_pub, signed_prekey_pub, signed_prekey_sig, last_seen_at, revoked_at)`
- `prekeys(id, device_id, key_id, public_key, used_at)` — one-time prekeys, deleted on use.
- `conversations(id, type, created_by, created_at, last_seq)` — `type` 1:1/group.
- `participants(conversation_id, user_id, role, joined_epoch, left_at)`
- `messages(id, conversation_id, sender_user_id, sender_device_id, client_msg_id, seq, kind, created_at)` + `message_envelopes(message_id, recipient_device_id, ciphertext, header)` — one row per recipient device.
- `receipts(message_id, device_id, state, ts)`; `read_cursors(conversation_id, device_id, up_to_seq)`.
- `requests(id, from_user, to_user, conversation_id, state, envelope_id, created_at, expires_at)`
- `blocks(owner_id, blocked_user_id, created_at)`; `reports(id, reporter_id, reported_user_id, reason, details, created_at)`
- `media_objects(id, owner_id, object_key, sha256, bytes, mime, created_at)`; `push_tokens(device_id, token, platform)`.
- `group_epochs(conversation_id, epoch, sender_key_distribution_state)`.

Indexes: unique `(sender_device_id, client_msg_id)` (idempotency), `(conversation_id, seq)`, `(to_user, state)` for requests, `(owner_id, blocked_user_id)`. Retention: ciphertext 30 days for offline queues; metadata minimized; reports retained per policy.

## 5. WebSocket messaging architecture

- WSS JSON frames (spec v1.1): `hello/welcome`, heartbeat 30 s, `message.send` → `message.ack` with `messageId`/`seq`, receipts, `sync`/`message.batch`, `resume`.
- Server is a relay: validates auth/membership/blocks, assigns `seq` in a Postgres transaction, stores per-device envelopes, publishes to Redis pub/sub for the recipient's connected node; offline devices keep rows in `message_envelopes` for replay.
- Fan-out is per device (multi-device); no plaintext server-side.
- Scaling: sticky sessions not required (state in Redis/Postgres); add nodes behind a TLS-terminating proxy.

## 6. Offline delivery and reconnection

- Undelivered ciphertext kept 30 days (configurable), capped per conversation; `queue.overflow` notice on drop.
- Client outbox persists unsent messages with a single `clientMsgId` reused across retries; ack updates state.
- Reconnect: exponential backoff + jitter; `resume` with per-conversation `lastAppliedSeq`; server replays or issues `RESUME_DENIED` → full `sync` paged ≤200.
- Dedupe: server unique index; client dedupe by `messageId`/`seq`.

## 7. E2EE implementation (legally compatible, maintained)

Two viable, real options (no custom cryptography):

1. **libsignal (`signalapp/libsignal`, AGPL-3.0)** — X3DH + Double Ratchet + Sender Keys, prebuilt Android AAR. Simplest integration, but AGPL requires the distributed client (and modified server components) to be open-sourced under AGPL-compatible terms.
2. **vodozemac (`matrix-org/vodozemac`, Apache-2.0)** — Olm (1:1 Double Ratchet) + Megolm (groups); Rust, needs a UniFFI/JNI wrapper for Android (extra work); permissive license, allows closed source. Megolm lacks post-compromise security; MLS (OpenMLS, MIT) is the long-term upgrade.

**Recommendation:** libsignal + AGPL open-source client (lowest cost, least custom work) **if** open-sourcing is acceptable; otherwise vodozemac with a small FFI wrapper. Decision required (see §16).

## 8. Device authentication, key management, recovery

- Registration: phone OTP → user + device; device generates identity/prekeys locally and uploads public halves.
- Auth: short-lived JWT + refresh token per device, hashed at rest; device revocation endpoint; one active socket per device.
- Key storage: Android Keystore (StrongBox when available) + SQLCipher for session state; keys never logged or synced in plaintext.
- Multi-device: per-device sessions, per-device envelopes; linking via QR + SAS confirmation on the existing device.
- Recovery: OTP re-verification on a new phone; identity reset is explicit (contacts see safety-number change); optional passphrase-encrypted key backup (Argon2id) with rate-limited retrieval; recovery codes; no silent escrow.

## 9. Push notification architecture

- FCM only as a wake-up hint: `{conversationIdHash, eventType}` — never sender, text, or media.
- App wakes, reconnects/syncs, decrypts locally; notification text rendered on device with user-controlled lock-screen privacy.
- Token rotation and per-device registration; fallback polling while socket is down (battery-aware).

## 10. Media and file storage

- Client encrypts media (per-file key) before upload; server stores opaque blobs in S3-compatible storage (MinIO locally, Backblaze B2 or Cloudflare R2 in production).
- Upload via pre-signed URL; metadata (size, mime, key envelope) travels in the E2EE message; 15-minute signed download URLs.
- Limits: 16 MB images/files v1; thumbnails generated client-side to avoid server-side plaintext.

## 11. Security, backups, monitoring, abuse prevention

- TLS 1.3 everywhere; certificate pinning in the app; secrets in env/secret store; least-privilege DB user.
- Backups: nightly Postgres dumps + object-storage versioning; restore drill monthly; backups encrypted.
- Monitoring: structured logs without message content or phone numbers, uptime checks, error tracking, metrics (connections, queue depth, latency).
- Abuse: Play Integrity/attestation, per-account global rate limits (not only per-recipient), new-account caps, report/block workflows, phone-hash bans, manual review queue. E2EE means no server content scanning — accepted trade-off.

## 12. Development and production server requirements

- Local: laptop/desktop with Docker (8 GB RAM recommended), Android emulator + physical device, MinIO.
- Private testing VPS: 2 vCPU / 4 GB RAM / 40–80 GB SSD; Docker Compose.
- Early public launch: 4 vCPU / 8 GB RAM / 80–160 GB SSD, separate volume for Postgres, object storage offloaded; add a second node only when concurrent sockets exceed a few thousand.

## 13. Hosting comparison (approximate; verify current pricing)

| Provider | Entry plan | ~Price/mo | Notes |
|---|---|---|---|
| Hetzner | CX22 (2 vCPU/4 GB/40 GB) | ~€4 | Best price/performance; 20 TB traffic included; EU/US regions |
| Hetzner | CX32 (4 vCPU/8 GB/80 GB) | ~€7 | Strong early-launch value |
| DigitalOcean | Basic 2 GB/1 vCPU | ~$12 | Simple UX, good docs; 1 TB transfer |
| DigitalOcean | Basic 4 GB/2 vCPU | ~$24 | Higher cost per GB |
| AWS Lightsail | 2 GB/2 vCPU | ~$12 | Predictable billing; AWS ecosystem; 2 TB transfer |
| AWS Lightsail | 4 GB/2 vCPU | ~$24 | Comparable to DO |

Object storage: Backblaze B2 ~$6/TB-month; Cloudflare R2 ~$0.015/GB-month with free egress; Hetzner Storage Box ~€4/TB. SMS OTP is the variable cost (~$0.01–0.05 per message) — cap and monitor it.

## 14. Estimated monthly costs

- **Development (local):** $0 infrastructure; ~$10/year domain (optional).
- **Private testing:** ~$5–8/mo (Hetzner CX22 + backups) + ~$0–10 SMS for a small tester group.
- **Early public launch:** ~$15–35/mo (CX32 + object storage + backups) + SMS OTP (e.g., 2,000 signups ≈ $20–100 one-off) + optional error tracking.
- **Growth:** scale vertically first (CX42 ~€16), then split DB/Redis; costs remain dominated by SMS and media egress.

## 15. Development roadmap

0. Decisions + threat-model sign-off; repo and CI (lint, tests, SBOM/license check).
1. Local backend skeleton: auth, devices, Postgres schema, Docker Compose; health checks.
2. WebSocket core: hello/welcome, heartbeat, send/ack, seq assignment, idempotency tests.
3. E2EE integration: prekeys, X3DH session, 1:1 encrypt/decrypt, safety numbers.
4. Android vertical slice: login, conversation list, chat send/receive, Room persistence.
5. Requests, blocks, reports (server-enforced) + UI.
6. Groups: create/membership, Sender-Key epochs, join/leave/removal tests.
7. Multi-device: linking (QR+SAS), per-device envelopes, revocation.
8. Offline/reconnect: outbox, resume/sync, queue overflow handling.
9. Media: encrypted upload/download, thumbnails, limits.
10. Push: content-free FCM, notification privacy settings.
11. Hardening: rate limits, attestation, backups/restore drill, monitoring, load test.
12. Private beta → external security review → public launch.

## 16. Decisions requiring approval

1. E2EE library: libsignal (AGPL, open-source client) vs vodozemac (Apache-2.0, extra FFI work).
2. Backend stack: Kotlin/Ktor (recommended) vs Go.
3. Groups: Sender Keys/Megolm for v1 with MLS later vs MLS now.
4. Multi-device in v1 vs v1.1 (per-device fan-out adds complexity).
5. Media size limits and object-storage provider.
6. Recovery: passphrase backup + recovery codes; cooldown length.
7. Sealed sender/padding: padding now, sealed sender deferred.
8. Push: content-free FCM policy.
9. SMS provider and per-country budget cap.
10. Hosting: Hetzner (recommended for cost) vs DigitalOcean/Lightsail; region choice.
11. Open-sourcing the client (required if libsignal is chosen).
12. External security review budget/timing.
