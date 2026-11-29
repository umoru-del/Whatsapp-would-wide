# Feasibility Review and Revised Architecture

Reviewed against the actual development machine: **aarch64 Linux, 3.7 GB RAM**, Java runtime only (no `javac`/Gradle), no Docker, Rust, Postgres, Redis, Android SDK or adb; Node.js and Python available. Findings below supersede the corresponding sections of `SYSTEM_ARCHITECTURE.md`. No code, hosting, or purchases made.

## 1. vodozemac on Android (JNI/UniFFI) — realistic?

Feasible, but it is a real engineering project, not a dependency drop-in:

- Build a small Rust `cdylib` exposing vodozemac (`Account`, `Session`, `GroupSession`, pickling) through **UniFFI**; generate Kotlin bindings.
- Cross-compile for `arm64-v8a`, `armeabi-v7a`, `x86_64` with `cargo-ndk` + Android NDK; package `.so` files in `jniLibs`; keep 16 KB page-size alignment for Android 15+.
- Implement Kotlin-side persistence for pickled sessions/keys (SQLCipher), prekey lifecycle, error mapping, and thread-safety wrappers.
- Ongoing burden: Rust toolchain + NDK versions, vodozemac API/pickle-format changes, security updates, ABI testing, CI matrix. Estimate 2–4 focused weeks for an experienced engineer; materially longer for a beginner team, plus recurring maintenance.
- No official standalone Android artifact exists; the ready-made bindings live inside matrix-rust-sdk, which drags in the Matrix platform we excluded.

## 2. libsignal comparison

- Ships a prebuilt Android AAR with native libraries (`org.signal:libsignal-client`; confirm coordinates per release). Java/Kotlin API with pluggable key/session stores — far less integration work than vodozemac.
- **License: AGPL-3.0** (verified). Distributing the app linked to it triggers copyleft/source-availability obligations; the network clause mainly affects modified server software that links it (our relay does not). This is not legal advice — obtain counsel before release.
- If open-sourcing the client is acceptable, libsignal is the lower-risk technical choice (best-reviewed implementation, maintained by Signal Foundation).

## 3. Recommended encryption path

1. **One-to-one first**, using libsignal (AGPL, open-source client) or vodozemac (Apache-2.0, custom FFI) — decision needed.
2. Validate with a **transport-first milestone** using opaque envelopes (no crypto), then plug in the library behind a `CryptoEngine` interface.
3. Groups only after 1:1 E2EE passes tests: Sender Keys via libsignal/vodozemac, or MLS (OpenMLS) later.
4. Never implement primitives or ratchets by hand; use library test vectors.

## 4. PostgreSQL schema — gaps found

Missing/underspecified in the current schema:

- `users`: add `UNIQUE(phone_hash)`, `UNIQUE(lower(handle))`, `status` check (`active|suspended|deleted`), `deleted_at`, `locale`, `updated_at`.
- `devices`: add `UNIQUE(user_id, identity_key_pub)` (rotation-aware), `revoked_reason`, `device_list_version`, `last_prekey_refill_at`.
- `prekeys`: `UNIQUE(device_id, key_id)`, `ON DELETE CASCADE`, low-watermark counter on `devices`.
- `conversations`: `CHECK(type IN ('direct','group'))`, `last_seq BIGINT NOT NULL DEFAULT 0`, `deleted_at`; canonical 1:1 uniqueness via `direct_pairs(user_low_id, user_high_id UNIQUE)`.
- `participants`: `PRIMARY KEY(conversation_id, user_id)`, role check, `joined_epoch`, `left_at`; partial unique index for one active membership.
- `messages`: `UNIQUE(conversation_id, seq)`, `UNIQUE(sender_device_id, client_msg_id)`, `kind` check, nullable `body` (media-only), `reply_to`, `edited_at`, `deleted_at`, `expires_at`; **no plaintext column**.
- `message_envelopes`: `PRIMARY KEY(message_id, recipient_device_id)`, `created_at`, `delivered_at`, `expires_at`; index `(recipient_device_id, created_at)` for queue scans and `(expires_at)` for GC.
- `receipts`: `PRIMARY KEY(message_id, device_id)` with monotonic state check; `read_cursors` PK `(conversation_id, device_id)` + trigger enforcing `up_to_seq <= conversations.last_seq`.
- `requests`: partial unique `(from_user, to_user) WHERE state='pending'`; `delivered_at`, `seen_at`, `expires_at`, `resolved_at`; index `(to_user, state, created_at)`.
- `blocks`: PK `(owner_id, blocked_user_id)`, reverse index for enforcement; `reports`: reason check/enum, `status`, `reviewed_by`, `reviewed_at`.
- `media_objects`: `UNIQUE(object_key)`, `UNIQUE(sha256)`, `status(pending|ready|deleted)`, encryption nonce/key-envelope metadata, `expires_at`, ref count.
- `push_tokens`: PK `(device_id, token)`, platform check, `last_seen_at`.
- `group_epochs`: PK `(conversation_id, epoch)`, `committer_device_id`, `state`, timestamps.
- Add: `refresh_tokens` (hashed, per device), `otp_requests`, `user_settings`, `key_backups`, `audit_log`, `schema_migrations`.

**Message expiry:** `expires_at` on messages/envelopes + scheduled GC (server deletes envelopes at expiry; clients delete locally); retention job must be idempotent and audited. **Request delivery:** store envelope, mark `delivered_at` on push/socket delivery, `seen_at` on fetch; expiry job; accept promotes queued envelopes into the conversation atomically. **Multi-device sync:** per-device `read_cursors`, per-device envelopes, `device_list_version`, and a `sync_cursors(device_id, conversation_id, last_seq)` table; receipts fan out per device.

## 5. Redis Pub/Sub is not durable

Correct — Pub/Sub drops messages when no subscriber is connected. Revised delivery:

- **PostgreSQL is the source of truth**: `message_envelopes` rows are the durable per-device queue.
- Transactional **outbox** table written in the same transaction as the message; a worker publishes wake-ups via Redis **Streams** (consumer groups, at-least-once) or Pub/Sub purely as a low-latency hint.
- Clients always reconcile with `sync` by `seq`; replayed duplicates are ignored by `messageId`/`seq`.
- Redis loss only delays wake-ups; no message loss. Add `delivered_at` updates driven by client acks, not by pub/sub success.

## 6. Android background execution and FCM reality

- Android 14+ requires `foregroundServiceType` declarations (e.g., `dataSync`/`connectedDevice`) and matching permissions; Android 15 tightens FGS timeouts. Play policy restricts long-running sockets.
- Doze/app standby can freeze sockets; assume the socket is **best-effort**: FCM high-priority data messages wake the app, which reconnects briefly, syncs, and sleeps.
- Request notification permission (Android 13+); provide user-consented battery-optimization exemption, but do not depend on it.
- Reconnect: `ConnectivityManager` network callbacks, exponential backoff with jitter, ping/pong timeout, `resume` cursors; WorkManager for outbox/sync with unique work names and retry policies.
- FCM is not ordered or guaranteed; treat it as a hint only, never as message transport. Rotate tokens; content-free payloads.

## 7. Encrypted media

Client generates a random per-file key, encrypts with chunked AEAD (e.g., AES-256-GCM via the crypto library), uploads ciphertext via pre-signed URL, and sends key+nonce in the E2EE message. Integrity: AEAD tag + SHA-256 of ciphertext. Thumbnails generated client-side and encrypted the same way. Server stores opaque blobs, enforces quotas, and never scans content (accept the abuse trade-off). Downloads use short-lived signed URLs; local cache in SQLCipher-backed storage.

## 8. Local development on this machine (Debian/aarch64/Termux-like)

- **Backend: feasible with adjustments.** No Docker/Postgres/Redis installed, but packages can be installed; with 3.7 GB RAM, run Postgres + Redis + one app process, or start with SQLite for early transport tests. **Node.js is available**, so a TypeScript backend (Fastify + `ws` + `pg`) is the lowest-friction local stack; Kotlin/Ktor requires installing a JDK + Gradle and is heavier here.
- **Android builds: not feasible on this device.** No Android SDK/Gradle/emulator. Use free GitHub Actions CI to build APKs, install via `adb` from a laptop/phone, or use a second machine. Termux can run `adb` for installs but not a practical full Android build environment.
- **Rust/vodozemac cross-compilation: not practical here** (no Rust/NDK); do it in CI or on a laptop.

## 9. Paid vs free during development

- **Free:** FCM, Let's Encrypt TLS, GitHub Actions (free minutes), Sentry free tier, Cloudflare R2 free tier (10 GB), Backblaze B2 free 10 GB, local Postgres/Redis/MinIO.
- **Paid:** SMS OTP (main variable cost; use a fixed dev OTP locally and email/allowlist for testers), domain (~$10/yr), VPS for remote testing, Google Play Console ($25 one-time), optional error tracking beyond free tier.
- **Not needed yet:** production hosting, paid object storage, commercial crypto licenses.

## 10. Revised architecture deltas

1. Backend for local/dev: **Node.js + TypeScript (Fastify, ws, pg)**; Kotlin/Ktor optional later. Same protocol/DB either way.
2. Durable delivery: Postgres outbox + per-device envelope queue; Redis Streams only for wake-ups.
3. Schema additions in §4 (constraints, indexes, expiry, sync cursors, auth/OTP/audit tables).
4. Socket is best-effort; FCM wakes and syncs; WorkManager handles outbox.
5. Android builds via CI, not this machine.
6. Crypto behind a `CryptoEngine` interface; transport milestone first, then libsignal or vodozemac.

## 11. First development milestone (practical)

**M1 — Local transport and storage core (no E2EE yet):**
- Postgres schema v1 with the constraints/indexes above; migrations tool.
- Fastify server: dev OTP (fixed code), device registration (placeholder keys), JWT.
- WebSocket: hello/welcome, heartbeat, `message.send`/`ack` with per-conversation `seq`, idempotency by `(sender_device_id, client_msg_id)`.
- Offline replay: envelopes stored per device; `sync`/`batch`/`resume`; outbox wake-up.
- CLI test client (Node) with two simulated users; automated tests: duplicate send, reconnect, out-of-order, block enforcement, request accept/decline.
- Acceptance: 1,000-message soak with zero duplicates/loss; restart server mid-send and recover; schema migration up/down tested.

**M2 (next):** 1:1 E2EE with libsignal (or vodozemac), safety numbers, key-change warnings; then groups.

## 12. Decisions requiring approval

1. Crypto: libsignal (AGPL, open-source client) vs vodozemac (Apache-2.0, FFI work).
2. Backend language for dev: Node/TypeScript (recommended for this machine) vs Kotlin/Ktor.
3. Accept M1 without E2EE (transport first) — recommended.
4. Local DB for early tests: Postgres (recommended) vs SQLite.
5. CI for Android builds (GitHub Actions) and signing-key handling.
6. Dev OTP bypass policy and SMS provider/budget for beta.
7. Retention periods (offline queue 30 days; metadata minimization).
