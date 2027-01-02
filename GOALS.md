# Goals

A floating orb on the Windows desktop that holds Issac's to-do list, so checking it never means opening another app. [from repo: README.md]

## Success looks like
- Hover shows the list; add, tick, rename, recategorise and cancel all work from the panel without opening a window. [from repo: README.md]
- Tasks are never lost: deletes are soft, a damaged file is moved aside, concurrent writers (app, Claude connector, sync) go through one locked store. [from repo: AGENTS.md]
- Claude can add, list and change the status of tasks through the local connector, and cannot delete. [from repo]
- The orb stays out of the way: hidden for fullscreen apps, faded and click-through when idle, no taskbar entry. [from repo]
- Sync with tend stays inside the Upstash quota while keeping the list current on the phone. [inferred from the sync commits (#41, #42, #46)]
- `npm run typecheck` and `npm test` stay green on every PR (CI runs both). [from repo: .github/workflows/ci.yml]

## Subsystems
- Task store (`src/shared/store.ts`, `task-ops.ts`): `tests/store.test.ts`, `lock.test.ts`, `task-ops.test.ts`, `merge-remote.test.ts`.
- MCP connector (`src/mcp/server.ts`): `tests/mcp.test.ts` (spawns the built bundle against a temp file).
- Sync (`src/main/sync.ts`, `src/shared/sync-status.ts`): `tests/sync.test.ts` with an injected fetch, no network.
- Window behaviour (visibility, fullscreen, pointer, layout, login item): `tests/visibility.test.ts`, `fullscreen.test.ts`, `pointer.test.ts`, `layout.test.ts`, `login-item.test.ts`.
- Real app: `npm run test:e2e` (Playwright Electron, opens a window; not in CI).

## Not goals
- No accounts, no cloud (README says everything is in one local file; tend sync is optional and off without `sync.json`). [from repo]
- The connector never deletes. [from repo]

## Decisions (Issac, 2026-12-31)

- No success metric needed: a personal project built to help you. "Works and does not lose tasks" is the bar.

## Still open

- e2e in CI: default chosen, stays manual because it opens a window.
- README says "no cloud" but sync to tend is a core feature: default chosen, reword the README to name sync as the one exception.
