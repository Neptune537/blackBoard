# Blackboard Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **PII Isolation**: `/users/{userId}` stores operator email and profile metadata. Only the authenticated, email-verified user whose `request.auth.uid == userId` may `get`, `create`, or `update` their own profile. `list` and `delete` are denied.
2. **Master Gate (Relational Sync)**: `/users/{userId}/sessions/{sessionId}` requires that the parent `/users/{userId}` profile document exists and that `request.auth.uid == userId == incoming().ownerId`.
3. **Strict Schema & No Shadow Fields**: Both `OperatorProfile` and `OperatorSessionMeta` validate required keys, allowed keys (`hasAll` + `hasOnly`), exact field types, `maxLength`, and regex patterns matching `firebase-blueprint.json`.
4. **Immutable Ownership & Timestamps**: `uid`, `ownerId`, `sessionId`, `bridgeUrl`, and `createdAt` cannot change after creation; `createdAt` (on create) and `updatedAt` (on create/update) must equal `request.time`.
5. **Terminal State Locking**: Once an `OperatorSessionMeta` document has `status == 'closed'`, no further updates are permitted.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Read** on `/users/uid-1` (`auth == null`).
2. **Unverified Email Write** on `/users/uid-1` (`email_verified == false`).
3. **Cross-User PII Read** on `/users/uid-2` authenticated as `uid-1`.
4. **Users Collection List Scraping** (`list /users`) as authenticated `uid-1`.
5. **Identity Spoofing on Create**: `/users/uid-1` with `{ uid: "uid-2", ... }`.
6. **Shadow Field Injection (Privilege Escalation)**: `/users/uid-1` with extra field `{ isAdmin: true }`.
7. **Oversized String / ID Poisoning**: `/users/uid-1` with `preferredAgentName` > 32 chars or invalid document ID containing spaces/slashes.
8. **Client-Forged Timestamp**: `/users/uid-1` with client timestamp != `request.time`.
9. **Immutable Field Tampering**: Updating `uid` or `createdAt` on `/users/uid-1`.
10. **Orphaned Subcollection Write**: Creating `/users/uid-1/sessions/sess-1` when parent `/users/uid-1` does not exist.
11. **Terminal State Re-Opening**: Updating `/users/uid-1/sessions/sess-1` from `status: "closed"` back to `status: "active"`.
12. **Value Poisoning on Allowed Update Key**: Updating `title` on `/users/uid-1/sessions/sess-1` to a boolean or 200-char string.
