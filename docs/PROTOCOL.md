# WebSocket Protocol Specification v1.1 (E2EE by design)

Transport: WSS (`/v1/ws`), JSON frames (UTF-8), one socket per device session. Media over signed URLs, never WS. UTC timestamps.
Crypto: **Signal Protocol** (X3DH + Double Ratchet + Sender Keys) via reviewed **libsignal** (`org.signal:libsignal-android`); primitives from libsodium/BoringSSL. No custom cryptography.

## 0. Envelope and error codes

`{"v":1,"type":"<type>","id":"<ulid>","ts":"...","data":{...}}`
Errors: `{type:"error",data:{code,message,retryable}}`; codes: `AUTH_FAILED, TOKEN_EXPIRED, FORBIDDEN, BLOCKED, RATE_LIMITED, NOT_FOUND, CONFLICT, VALIDATION, SERVER_BUSY, RESUME_DENIED`.

## 1. End-to-end encryption (core, not optional)

**Identity and prekeys.** Each device generates: identity keypair `IK` (Curve25519), signed prekey `SPK` (+ signature by IK), batch of one-time prekeys `OPK`. Public halves upload to server; private keys never leave the device. Server is an untrusted relay for public prekey bundles.

**Session establishment (X3DH).** Sender fetches recipient device bundle, verifies SPK signature, computes `DH(IK_A,SPK_B)||DH(EK_A,IK_B)||DH(EK_A,SPK_B)||DH(EK_A,OPK_B)` → HKDF → root key; OPK consumed (server deletes). Both sides derive the same secret; identity keys are compared out-of-band via **safety numbers**.

**Message encryption (Double Ratchet).** Every message: header `{dhPub, pn, n, epoch}` + AEAD ciphertext (AES-256-GCM or ChaCha20-Poly1305). Ratchet advances per message; skipped keys retained (bounded) for out-of-order delivery; replayed/duplicate `(dhPub,n)` rejected. Server sees only `conversationId`, sizes, timing.

**Key storage (Android).** Master key in **Android Keystore** (StrongBox when available); SQLCipher-encrypted DB stores identity keys, sessions, prekeys; tokens in Keystore-backed EncryptedSharedPreferences. Keys never logged, never in backups unless user opts into encrypted key backup (§6).

**Multi-device.** Each device has its own identity and sessions. A sender encrypts the plaintext separately for **every recipient device** (per-device fan-out) and submits a `deviceCiphertexts` map. New devices are linked via QR provisioning: existing device sends an encrypted provisioning bundle (identity trust + history) over a local E2EE channel. No plaintext or private keys on the server.

**Groups.** **Sender Keys**: each member-device generates a SenderKey (chain key + signing key), distributed to other members via pairwise Double Ratchet sessions. Group messages are encrypted once with the sender key, signed, and fanned out. Membership changes start a **new sender-key epoch** (§4).

## 2. Authentication and connection management

1. `POST /v1/auth/otp/request` → SMS; `POST /v1/auth/otp/verify` → `{accessToken(15m), refreshToken(30d), userId, deviceId, deviceKeysRegistered:true}`.
2. WSS with `Authorization: Bearer`; `hello` → `welcome {sessionId, serverTime, heartbeatSec:30, resumeWindowSec:86400, minProtocol:1}`.
3. Heartbeat 30 s; 2 missed → reconnect. Idle socket closed at 90 s.
4. Refresh on `TOKEN_EXPIRED`; one socket per `deviceId`; new login invalidates old socket (`FORBIDDEN`).
5. Backoff 1→2→4→8→16→30 s + jitter; reconnect sends `resume` with per-conversation `lastAppliedSeq`.

```json
{"v":1,"type":"hello","id":"01H","data":{"deviceId":"dev-7f2","appVersion":"1.0.0"}}
{"v":1,"type":"welcome","id":"01H","data":{"sessionId":"s-88","serverTime":"2026-01-05T10:00:00Z","heartbeatSec":30,"resumeWindowSec":86400}}
```

## 3. Worldwide registration, phone numbers, OTP

- **Numbers:** canonical E.164 using Google **libphonenumber** on client and server; country inferred from SIM/network but user-selectable; validation per region; no IP/geo gating.
- **OTP delivery:** SMS via provider with per-region routing; fallbacks: voice call, then email (if user added one). Codes: 6 digits, 10 min TTL, single use, bound to `(phoneHash, deviceId)`.
- **Limits:** resend 60 s, 5 sends/hour/number, 3 verify attempts per code, 10/hour/IP, 20/day/device; Play Integrity/reCAPTCHA before first send; progressive delays on failures.
- **Abuse/cost:** SMS is the main cost — per-country pricing, monthly budget caps, velocity checks, disposable/virtual number detection, blocked prefix lists, fraud scoring; fall back to voice for high-risk regions; never reveal whether a number is registered (generic responses).
- **Privacy:** server stores `phoneHash` (HMAC with server key) + encrypted number for support only; numbers never in search results or on the wire.

## 4. Message IDs, sequence numbers, idempotency (corrected)

- **One `clientMsgId` per logical message**, generated once when the user taps send (ULID, stored with the outbox row) and **reused for every retry, reconnect, or duplicate delivery attempt**. Never regenerate.
- `messageId` = server UUID; `seq` = gap-free, strictly increasing per conversation, assigned in the same transaction as insert.
- **Server dedupe:** unique index `(senderDeviceId, clientMsgId)`. On conflict the server returns the **stored original ack** (`messageId`, `seq`, `state`) without re-inserting or re-fanning-out. Concurrent duplicates resolve via DB constraint (insert-or-select), never check-then-insert.
- Client dedupes inbound by `messageId` and ignores `seq <= lastAppliedSeq`; receipts use monotonic `upToSeq`. Result: at-least-once transport, exactly-once effect.

## 5. Message requests with encrypted content

- Non-contact send: sender creates an X3DH session and encrypts the first message(s) as usual. The ciphertext envelope is uploaded to `POST /v1/requests` with `{requestId, toUserId, conversationId, envelope}`; the server stores it **opaque** (cannot decrypt) and notifies the recipient only with metadata (sender identity, time, size).
- Recipient client fetches `GET /v1/requests/{id}/envelope`, decrypts locally, shows a **neutral preview** ("Message request from Alice") — no server-side content inspection. Sender may optionally include an E2EE plaintext preview the recipient chooses to render.
- `request.respond {requestId, action: accept|decline}` toggles state only; on accept the envelope is delivered normally (or re-fetched if already downloaded); on decline it is deleted after a retention window and the sender receives no receipt.
- Server never has plaintext at any point; blocking/abuse reports on requests rely on recipient-side evidence plus metadata.

## 6. Group history and access control

- Server stores only ciphertext + membership events; it cannot read history.
- **Join:** new member is added at the current **epoch**; they can decrypt only messages from their join epoch onward. Optional admin-approved **history bundle** (re-encrypted to the new member's device by an existing member) covers earlier messages; never automatic.
- **Leave/removal:** membership change bumps the epoch; every remaining device generates/rotates its SenderKey and distributes it via pairwise sessions. Removed member receives `group.removed`, is denied new keys, and cannot decrypt future messages. Their local copy of past history is not revocable.
- **Multi-device:** each device of a member is a separate recipient in the epoch key distribution.
- Non-members get `FORBIDDEN`; membership changes broadcast `group.member_changed` with `{userId, action, actorId, epoch}`.

## 7. Receipts, offline queues, reconnection

- States `sent → delivered → read`; `receipt.delivered {messageIds}`; `receipt.read {upToSeq}` (batched). Privacy suppression enforced server-side (server just doesn't forward).
- Server queues ciphertext per recipient device (30 d / 10k per conversation). On connect: `sync {cursors}` → `message.batch` pages ≤200 → `sync.done`; `resume` replays missed events or `RESUME_DENIED` → full sync.
- Device outbox in Room + WorkManager; resend uses the **same `clientMsgId`**.

## 8. Blocking and reporting

`block.add {userId}` → server rejects `message.send` (`BLOCKED`), auto-declines pending requests, hides chat for blocker; `report.create {userId, conversationId, reason, details, alsoBlock}` → moderation record. Enforcement server-side; UI advisory only. Unblock does not restore requests. Recipient-side reports may include decrypted evidence the user chooses to share.

## 9. Account and key recovery (phone change/loss)

- **Re-verification:** new number/device proves control via OTP; server issues new device credentials. Old device sessions revoked.
- **Key continuity:** identity keys are device-local. Without backup, a new device has a **new identity** → contacts see changed safety numbers (explicit warning); past E2EE history is unreadable unless restored from backup.
- **Encrypted key backup (optional, opt-in):** identity + session + sender-key state exported client-side, encrypted with a key derived from a user passphrase via **Argon2id** (or Android Auto Backup with Keystore-bound key); stored server-side as opaque blob. Restore requires the passphrase; server cannot decrypt. No silent key escrow.
- **Account recovery:** number change → OTP on new number + 7-day cooldown for sensitive actions; lost device → revoke via support/recovery code; group admins notified of identity changes.

## 10. Security, authorization, rate limiting, testing

- TLS 1.3; JWT access (15 m) with rotating `kid`; refresh tokens hashed at rest, revocable per device.
- Every frame authorized against `userId` + membership; client-supplied sender IDs ignored. Public prekey bundles are authenticated by SPK signature; safety-number changes surfaced to users.
- Rate limits: OTP 3/10 min; login 10/h; `message.send` 30/min + 1,000/day/recipient; requests 5 pending/recipient; search 30/min; connections 20/min. Payload caps: text 8 KB, frame 64 KB, batch 200.
- Anti-abuse: 24 h new-account messaging caps, report thresholds, metadata anomaly detection.
- **Security testing:** protocol test vectors (X3DH/Double Ratchet/SenderKeys from libsignal), fuzzing of frame parser, replay/tamper/out-of-order tests, MITM and SPK-signature forgery tests, downgrade tests (reject `v<1`), group epoch-rotation tests (removed member cannot decrypt), duplicate/retry idempotency tests, OTP brute-force and rate-limit tests, DB-leak test (server data yields no plaintext), device-loss/reinstall/recovery tests, clock-skew and socket-drop mid-send tests.
- **Failure scenarios documented:** server compromise → ciphertext + metadata only; device compromise → that device's keys only; reinstall without backup → history lost, identity reset; stale socket → resume/full-sync; queue overflow → explicit `queue.overflow`.

## 11. Android ↔ backend summary

REST OTP → tokens in Keystore; foreground connection service owns WSS; Room outbox → `message.send` (same clientMsgId on retry) → ack updates state; inbound frames decrypted then written transactionally (dedupe by messageId) → receipts; FCM is only a wake-up hint; UI observes Room only.
