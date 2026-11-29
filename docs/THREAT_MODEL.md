# Threat Model — Protocol v1.1 (security review)

Scope: WSS protocol, E2EE design, Android client, server relay. Adversaries: passive/active network, malicious server operator, compromised account/device, abusive users, nation-state-level observers. No claim of security merely from "uses Signal Protocol".

## 1. What the server still sees (despite E2EE)

- **Metadata:** who talks to whom, when, how often, message sizes/counts, group membership and changes, request/accept/decline events, online presence, IPs, device models/versions, push tokens, blocked/reported pairs.
- **Exploitable by:** server operator, subpoena, DB leak, traffic analysis by ISP.
- **Severity:** High (social graph is often the real secret).
- **Reduce:** sealed sender (encrypted sender identity + delivery tokens), padding/batching, delay-tolerant delivery, minimize retention, no plaintext logs, group metadata encrypted where feasible (MLS), IP hiding via relay.
- **Tests:** metadata inventory test; ensure logs contain no phone numbers/plaintext; traffic-analysis experiment on sizes/timing.

## 2. Dependency reality check (libsignal, Android)

- **Real/maintained:** `signalapp/libsignal` (Rust core + Java/Android bindings, Maven `org.signal:libsignal-client`/`libsignal-android`) is real and actively maintained by Signal Foundation; implements X3DH, Double Ratchet, Sender Keys, sealed sender.
- **License:** **AGPL-3.0** — copyleft; distributing a closed-source app linked to it triggers source-disclosure obligations (network use clause). This is a **product/legal blocker**, not a technical one.
- **Alternatives:** Matrix **Olm/Megolm** (Apache-2.0), **OpenMLS** (MIT, RFC 9420), or a commercial Signal license. Pin exact versions, verify signatures/checksums, track CVEs, minSdk compatibility (libsignal-android requires modern NDK/API; verify per release).
- **Severity:** High (legal), Medium (supply chain).
- **Tests:** dependency SBOM + license scan in CI; reproducible build; fuzz bindings; upgrade/CVE drill.

## 3. Identity verification, safety numbers, MITM

- **What can go wrong:** server substitutes a prekey bundle → full MITM; users never verify safety numbers; identity key changes silently after reinstall; number recycling enables impersonation.
- **Who:** malicious server, SIM-swap attacker, network attacker (if pinning absent).
- **Severity:** Critical if unverified.
- **Reduce:** mandatory safety-number verification UX (QR + 60-digit), key-change banners that block sending until acknowledged, key transparency log (auditable device/key history), certificate pinning, SPK signature checks (already), TOFU with explicit warnings.
- **Tests:** forged-bundle MITM test, key-change UX test, transparency-log consistency proofs, pinning bypass tests.

## 4. Multi-device, linking, revocation

- **What can go wrong:** server injects a rogue device into a user's device list → decrypts future messages; QR linking over an unauthenticated channel; revoked device keeps old sender keys and can decrypt until rotation; device-list races.
- **Severity:** Critical (rogue device = full read).
- **Reduce:** device list signed by identity key + transparency; linking requires SAS/QR confirmation on the existing device; revocation triggers epoch rotation and session teardown; per-device message keys; audit device list changes to contacts (optional).
- **Tests:** injected-device rejection, linking MITM test, revocation test (revoked device cannot decrypt new messages), concurrent device-add race.

## 5. Group Sender Key rotation (join/leave/remove)

- **What can go wrong:** v1.1 is underspecified — Sender Keys are pairwise-distributed; concurrent membership changes can fork epochs; removed member may retain keys for future if rotation is missed; new member receiving a "history bundle" from any member is unauthenticated; no post-compromise security per message; large groups scale poorly (O(n) distribution).
- **Severity:** High.
- **Reduce:** use **MLS (RFC 9420)** for groups (proper epoch commits, forward secrecy, post-compromise security, O(log n)); if Sender Keys retained, serialize membership changes through the server (single committer per epoch), rotate on every change, sign epoch metadata, define history policy explicitly.
- **Tests:** removed-member-cannot-decrypt, concurrent join/leave, epoch consistency, history-bundle authorization, 100-member scale.

## 6. Encrypted requests and spam

- **What can go wrong:** server cannot scan content → spam/abuse; sender can rotate accounts to bypass 5-pending cap; request envelopes can be dropped/withheld; "neutral preview" still leaks sender identity/timing; decline leaks to sender via timing if not padded.
- **Severity:** Medium–High (abuse), Medium (privacy).
- **Reduce:** pre-request proof-of-work or device attestation, global per-account rate limits (not only per-recipient), recipient-side allowlists, sender reputation, uniform timing/padding for accept/decline, report flow with optional client-side evidence.
- **Tests:** spam-account rotation, timing side-channel on decline, envelope withholding detection, rate-limit bypass.

## 7. Recovery, backups, account takeover

- **What can go wrong:** OTP/SIM swap takeover; weak passphrase on encrypted key backup → offline brute force; backup blob fetch not rate-limited; 7-day cooldown too weak; number recycling → new owner receives OTP and impersonates; no recovery codes.
- **Severity:** Critical.
- **Reduce:** Argon2id with high memory cost + per-backup salt, rate-limited/audited backup retrieval, app-level PIN/2FA, recovery codes, SIM-swap detection (carrier signals, device change alerts), number-recycling checks, key-change alerts to contacts, optional hardware-backed keys.
- **Tests:** brute-force cost benchmark, OTP abuse, SIM-swap simulation, backup restore authorization, cooldown enforcement.

## 8. Push notification privacy

- **What can go wrong:** FCM payloads leak sender/content to Google; notification text on lock screen; push token correlation; wake-up hints reveal activity timing.
- **Severity:** Medium.
- **Reduce:** content-free push (`{conversationIdHash, eventType}` only), fetch+decrypt on device, no sender name in payload, user-controlled lock-screen previews, token rotation.
- **Tests:** payload inspection, lock-screen preview settings, token rotation.

## 9. Blocking, reporting, abuse

- **What can go wrong:** blocked user creates new account; report evidence is client-supplied and forgeable; server cannot verify E2EE content; blocking races with in-flight messages; reports could be weaponized.
- **Severity:** Medium.
- **Reduce:** device/phone/attestation-level bans, server-enforced block checks at send and fan-out, optional recipient-shared decrypted evidence with consent, report rate limits, appeals process.
- **Tests:** block race (message in flight), new-account ban evasion, forged evidence handling, report flooding.

## 10. DB leaks, stolen devices, replay, compromised accounts

- **What can go wrong:** DB leak exposes ciphertext + rich metadata (see §1); stolen unlocked device exposes plaintext history and keys; replay of frames/receipts/requests; compromised account sends as user until revocation.
- **Severity:** High.
- **Reduce:** encrypt-at-rest, minimal retention, no plaintext logs; Keystore-bound keys, screen-lock requirement, remote wipe/revoke; Double Ratchet replay protection + idempotency keys for receipts/sync; session revocation, anomaly detection, re-auth for sensitive actions.
- **Tests:** DB-leak analysis, stolen-device (locked/unlocked) test, replay of every frame type, revoked-session send test.

## Incorrect / unsupported assumptions in v1.1

1. "Server stores only ciphertext" — ignores metadata; needs sealed sender and retention policy.
2. Sender Keys group design is underspecified for concurrent changes and history; MLS is the reviewed standard.
3. Device list authenticity is not addressed — server can inject devices (critical).
4. "Safety numbers" mentioned without UX/blocking behavior or key transparency.
5. Recovery cooldown/backup protections are too weak; passphrase backup vulnerable to offline guessing.
6. Push payloads not explicitly content-free.
7. Rate limits are per-recipient; spam needs global per-account limits and attestation.
8. No mention of certificate pinning or dependency license (AGPL) impact.
9. Request envelope withholding/drop is undetectable by design (availability, not confidentiality).
10. "no E2EE in v2" was removed, but no formal crypto review/test-vector plan was defined.

## Corrected security architecture (summary)

- 1:1: X3DH + Double Ratchet (libsignal AGPL or Olm Apache-2.0) with sealed sender, padding, pinning, safety numbers + key transparency.
- Groups: **MLS (RFC 9420, OpenMLS)** — epoch commits, FS/PCS, O(log n); fallback Sender Keys only with single-committer epochs.
- Multi-device: signed device lists + transparency, QR SAS linking, revocation → epoch rotation.
- Requests: opaque envelopes + attestation/PoW + global rate limits; uniform accept/decline timing.
- Recovery: Argon2id (high cost) + rate-limited retrieval + PIN/2FA + recovery codes + SIM-swap alerts.
- Push: content-free wake-up only.
- Ops: minimal metadata retention, no plaintext logs, SBOM/license CI, fuzzing, crypto test vectors, external audit before launch.

## Decisions requiring approval

1. Crypto library: libsignal (AGPL — legal review) vs Olm/Megolm (Apache-2.0) vs OpenMLS (MIT) vs commercial license.
2. Groups: MLS vs Sender Keys.
3. Sealed sender and padding in v1 (metadata protection) — cost/complexity.
4. Key transparency service in v1 vs later.
5. Recovery policy: passphrase backup allowed? hardware-backed only? cooldown length.
6. Push provider and content-free payload policy.
7. Spam controls: attestation/PoW vs phone-only.
8. Data retention periods for metadata and request envelopes.
9. External security audit budget/timing before launch.
