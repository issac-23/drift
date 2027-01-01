# AGENTS.md rules: which could be a check

Audited AGENTS.md (no CLAUDE.md here). Nothing was implemented. No git hooks installed in this repo; CI (`.github/workflows/ci.yml`) runs `npm run typecheck` and `npm test` only.

| Rule | Enforceable by | Exists already? | Suggested check |
|---|---|---|---|
| `src/shared/store.ts` stays free of Electron imports | lint/test | Partly: `tests/mcp.test.ts` bundles it into a plain-Node connector, which would fail if it imported Electron | grep or ESLint `no-restricted-imports` for `electron` in `src/shared/` and `src/mcp/` |
| All writes go through `store.ts` (lock, temp file, rename) | grep test | No | test that only `store.ts` calls `writeFile` on the tasks path |
| Tunable numbers live in `src/shared/config.ts`, not in components | lint | No (several literal timers remain in `src/main/sync.ts`) | ESLint `no-magic-numbers` scoped to `src/renderer/` |
| Validate every IPC argument in `src/main/index.ts` | review / test | Partly: handlers check `fromWindow(e)`; nothing proves each `ipcMain.on` validates args | test that each channel rejects wrong-typed args |
| No `-webkit-app-region` | grep test | No (grep is clean today; only a comment in `Ball.tsx` mentions it) | test failing on the string in `src/**/*.css`, `*.tsx` |
| Sync tests must set `DRIFT_SYNC_FILE` or a temp data file | test setup | Partly: `tests/sync.test.ts` uses it; no global guard | vitest setup file that sets `DRIFT_SYNC_FILE` to a nonexistent path |
| Never commit sync keys or URLs | secret scan | No | gitleaks-style pre-push hook or CI step |
| Server must keep working with and without `?since` support | test | Yes: sync tests cover full-list replies (per the AGENTS description; not re-run) | none |
| No attribution lines in commits, code or docs | commit-msg hook / CI grep | No | commit-msg hook rejecting `Co-Authored-By`, "Generated with" |
| `test:e2e` uses a temp data file | script | Via env in e2e config only | none needed |
| Hiding logic pure and unit-tested | test | Yes: `fullscreen.test.ts`, `visibility.test.ts` | none |
| Run e2e before release | CI | No: CI skips `test:e2e` | add a Windows CI job, or note it as manual |
