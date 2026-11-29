# Technical Decision Report — E2EE and messaging stack

Verification date: 2026-11-29. Licenses checked against the official repositories' LICENSE files where reachable. Anything not verified is marked **unverified**; no library, API, or license condition is invented.

## 1. One-to-one encryption

| Library | Repo | Language | License (verified) | Android integration | Maintenance | Beginner fit |
|---|---|---|---|---|---|---|
| libsignal | `signalapp/libsignal` | Rust core; Java/Android, Swift, Node bindings | **AGPL-3.0** (verified) | Published Maven artifact (AAR, e.g. `org.signal:libsignal-client`; confirm current coordinates in repo `java/README`) with prebuilt native libs — consumers do **not** need NDK | Actively maintained by Signal Foundation | Hard: native deps, large API, and AGPL obligations |
| vodozemac | `matrix-org/vodozemac` | Rust (Olm + Megolm) | **Apache-2.0** (verified) | No official Android artifact; requires UniFFI/JNI wrapper (matrix-rust-sdk provides this) | Maintained by Element/Matrix | Hard alone; practical only via matrix-rust-sdk |
| Olm (legacy) | `matrix-org/olm` | C/C++ | Historically Apache-2.0; LICENSE path returned 404 at review — **unverified** | NDK/JNI | Legacy; superseded by vodozemac | Not recommended for new work |
| OpenMLS | `openmls/openmls` | Rust (MLS, RFC 9420) | **MIT** (verified) | No official Android bindings; custom FFI needed | Active | Very hard |
| libsodium | `jedisct1/libsodium` | C (JNI wrappers exist) | ISC | NDK/JNI | Active | Primitives only — not a ratchet |
| Google Tink | `tink-crypto/tink-java` | Java/Android | Apache-2.0 | Native Gradle dependency | Active | AEAD/KMS only — not a messaging protocol |

**Risks:** AGPL is the decisive constraint: distributing a closed-source app linked with libsignal requires releasing the app's source under AGPL-compatible terms (network-use clause applies to server components too). Signal does not publish a public commercial-license program; do not assume one. **Costs:** all above are free of charge; AGPL's cost is legal/compliance, not fees.

## 2. Group encryption: Sender Keys vs MLS

- **Sender Keys** (libsignal, vodozemac/Megolm): one chain key per sender, distributed pairwise; O(n) distribution; **no post-compromise security**, no per-message forward secrecy; membership changes need explicit epoch rotation; concurrent changes are racy.
- **MLS (RFC 9420)** via OpenMLS: proper epochs, commits, FS/PCS, O(log n) commit size; message encryption is constant per epoch key. No official Android bindings; substantial integration work and operational complexity.
- **Megolm** (vodozemac): practical today via matrix-rust-sdk, but inherits the Sender-Key weaknesses above.

## 3. Device authenticity

- Signed device lists + transparency log: not provided by any library; must be built (server + client UX). Highest-value security control (prevents server device injection).
- libsignal/vodozemac provide per-device sessions but **not** authenticated device-list distribution.
- Revocation: library-level session teardown exists; epoch rotation and UI alerts are app work.

## 4. Metadata protection

- **Sealed sender** is a Signal *protocol+server* feature (sender certificates, delivery tokens); it is not a drop-in library toggle and requires significant server work. **Not in v1.**
- Padding: app-level; cheap to add (pad to fixed buckets).
- Retention minimization: policy/server work, no library.

## 5. Account recovery

- Encrypted key backup: client-side export encrypted with Argon2id (libsodium) or Keystore-bound key; rate-limited retrieval is server work. No library provides this end-to-end.
- Recovery codes and SIM-swap defenses: product/backend work.

## 6. Push notifications

- FCM (proprietary Google service, free) with **content-free payloads** (`conversationIdHash`, event type); decryption on device. No E2EE-specific library needed; privacy depends on payload discipline.

## 7. Spam protection

- No crypto library solves spam. Requires device attestation (Play Integrity), global per-account rate limits, recipient controls, and report workflows. E2EE prevents server content scanning by design — accept that trade-off.

## Corrections to the earlier threat model

1. `org.signal:libsignal-android` was asserted as the artifact; the verified published artifact family is `libsignal-client` (AAR). Exact coordinates must be confirmed per release.
2. "MLS O(log n)" referred to commit/tree cost; message encryption itself is constant per epoch — the earlier wording implied per-message cost.
3. libsignal consumers receive prebuilt native libraries; **NDK is not required** for app integration.
4. Sealed sender was listed as a mitigation without noting it requires server-side support and certificates; it is out of scope for v1.
5. The claim that only libsignal is maintained was wrong: vodozemac and OpenMLS are maintained.
6. The protocol's group section conflated Double Ratchet headers with Sender-Key epochs; groups use sender-key chains, not Double Ratchet.
7. Olm's current license could not be verified at review; vodozemac (Apache-2.0) is the maintained implementation.
8. Tink and libsodium were implied as E2EE options; they are primitives, not messaging protocols.

## Recommendation — simplest responsible architecture

**Option A (recommended for a beginner-led team): Matrix stack.**
Android client: `matrix-rust-sdk` (Apache-2.0) or `matrix-android-sdk2`; crypto: vodozemac (Olm/Megolm, Apache-2.0); backend: Synapse or Conduit homeserver (self-hosted).
- Pros: no custom crypto, no AGPL, real E2EE today, maintained ecosystem, push via FCM still possible, device verification UX exists.
- Cons: Matrix semantics/homeserver operations, Megolm group limitations (no PCS), less control over protocol, heavier dependency; migrating later to MLS is possible.

**Option B (custom backend, open source): libsignal + AGPL.** Technically simplest crypto integration but legally forces the app (and possibly server) to be AGPL. Only if open-sourcing is acceptable.

**Option C (not recommended now): OpenMLS + custom backend.** Best group properties but very high effort for a beginner team; revisit after v1.

## Decisions requiring approval

1. Stack: Matrix (A) vs libsignal/AGPL (B) vs OpenMLS (C).
2. If Matrix: homeserver choice (Synapse vs Conduit) and hosting.
3. Groups: Megolm now with MLS migration later (recommended) vs MLS from day one.
4. Sealed sender/padding: padding yes, sealed sender deferred (recommended).
5. Key transparency/device-list signing: defer to v1.1 (recommended) vs build now.
6. Recovery: passphrase-encrypted backup + recovery codes (recommended); cooldown length.
7. Push: content-free FCM payload policy.
8. Spam: Play Integrity + rate limits + recipient controls.
9. Metadata retention periods.
10. Budget for an external security review before public launch.
