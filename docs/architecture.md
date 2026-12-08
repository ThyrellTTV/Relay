# Architecture and decisions

2026-12-08: use a separate companion repository. Branchline is a Rust/egui Git client with repository profiles, an integrated terminal and worktree tools; extending its core with two agent protocols would couple its release cycle and Git UI to orchestration. Control Room opens selected repositories in the existing Branchline executable. No Branchline source is copied.

The browser talks only to a loopback Node service. State is written atomically outside the checkout. The service validates Host and Origin and requires an ephemeral server token for mutations. Provider processes are hidden, arguments are passed without shell interpolation, and each account has its own provider configuration directory. The UI never receives credential files. Profile labels are separate from provider-reported account identity.

Codex: one official app-server process per account, JSON-RPC over stdio. CODEX_HOME is a private profile directory; file-backed CLI credentials prevent cross-profile keychain reuse. Authentication, models, quota windows, approvals, conversations and available reset credits use app-server methods. No stored auth is imported from this Codex conversation.

Claude: the official Claude Code binary bundled with the Agent SDK, with a separate CLAUDE_CONFIG_DIR per profile. Login is the official binary's own flow. SDK queries stream responses, permission requests and usage reports. /usage is a provider local command; missing or unsupported reports remain unavailable. Settings and instructions are loaded from the chosen project. Provider credentials and API-key environment variables are not inherited from the app host.

Specialists have defaults; tasks pin account/model at creation and can override them. The PM and specialist conversations remain separate. A task records a parent session and can return a result to its parent without causing an unrequested inference call. Account switching never moves an opaque provider session to another login. Same-checkout concurrent sessions are serialized; a new task may instead use its own Git worktree. There is no automatic merging.

Usage dates are provider timestamps rendered in Europe/Amsterdam. Refresh does not reset usage. Codex reset credits require eligibility from the provider, a named confirmation and an idempotency key persisted before consumption. Claude reset redemption opens the official usage settings; there is no invented redemption endpoint. Browser login may differ from the selected CLI account, so the UI tells the user to verify the account there. No automatic paid fallback or account rotation.

Sources checked 2026-12-08:
- https://learn.chatgpt.com/docs/app-server
- Installed Codex 0.174.0-alpha.17 generated protocol types
- https://code.claude.com/docs/en/authentication
- https://code.claude.com/docs/en/agent-sdk/typescript
- https://code.claude.com/docs/en/legal-and-compliance
- https://support.claude.com/en/articles/17007452-what-is-a-limit-reset

Adapted from the December 6 handover and December 7 addendum: named role ownership, evidence before completion, one home for facts, task/result records, account/model routing and scoped review. The game-specific roles, brand materials and large imported lesson archive are not active instructions here.
