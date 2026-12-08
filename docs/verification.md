# Verification record

2026-12-08, Windows, Node 22.14.0.

- 23 tests pass: account isolation and routing, persistent sessions, quota normalization, reset eligibility and idempotent retry, local request boundaries, checkout conflicts, PM capabilities, provider event handling and startup cancellation, identity pinning, and DOM interaction tests including subscription labels.
- JavaScript syntax checks pass.
- Official Codex 0.174.0-alpha.17 starts in a fresh isolated profile, reports signed out, and creates a thread without making an inference call.
- The real Codex thread loaded the Control Room MCP server successfully and discovered list_team, assign_task, task_status and wait_for_task.
- Official Claude Code bundled with Agent SDK 0.3.337 starts in a fresh isolated profile and reports signed out. A real SDK /usage invocation completes without an inference call; no subscription usage is available without a login.
- Two distinct user-signed-in Codex identities each completed a minimal live reply through Control Room, and each returned usage and model availability. Their reported plan values are prolite and free. No credentials were copied or inspected.
- No reset credits were consumed, no paid fallback was selected, and no existing repository source was modified.

Visual inspection is not complete: both the embedded browser host and the Windows native computer-use pipe were unavailable. DOM tests are not screenshot evidence. Signed-in Claude conversation/usage and real provider reset redemption remain unverified. These require the corresponding signed-in account and, for redemption, an intentional user action.
