# Relay

Formerly Control Room. Preserve the existing executable name/path, app ID, private data directory and protocol identifiers so upgrades retain taskbar pins, logins and history. Public-facing branding is Relay. `public/icon.svg` owns the icon; `npm run build:icons` renders all Windows sizes from it.

Standalone Windows desktop app for multiple repositories and separately authenticated Codex and Claude Code profiles. Electron, Node 22+, native ES modules, sandboxed HTML UI. Keep Branchline, HAVEP and TAOM unchanged unless explicitly requested.

Read README.md and docs/architecture.md for scope and provider contracts. Run npm test and npm run check after behavioral changes. Run npm start for desktop development; npm run start:web is an optional browser debugging mode. Package with npm run build:win. Run the packaged --smoke-test only with CONTROL_ROOM_DATA pointing at a disposable test directory. Test provider adapters without consuming real account usage; a real signed-in smoke test must be reported separately.

Use official clients for authentication. Never read or copy subscription tokens, log credentials, or silently change accounts, providers, billing modes or permission policies. Account directories are outside the repo under LOCALAPPDATA/ControlRoom. Never commit runtime state. A missing usage value is unknown, never zero. Reset actions require an explicit user confirmation and retain their idempotency key after uncertain failures.

Each session pins its repository, role, account and model. Account changes start a new session. Parallel writers require separate worktrees. Record evidence, known limits and next steps; distinguish adapter tests from live provider tests. Keep rules here short and put detailed procedures in their owning guide. No automatic push, publish or deployment.
