# git-conflict

A CLI-invoked, IntelliJ / GitKraken-style **three-way merge conflict resolver** for macOS and Linux.

You keep using git from the terminal. When a merge stops on conflicts, run:

```bash
git conflicts
```

A window opens listing every conflicted file. For each file you get:

- **Local (ours)** / **Base (common ancestor)** / **Remote (theirs)** — read-only, syntax-highlighted reference panes
- **Result** — a fully editable editor (Monaco) seeded with git's working-tree output. You can type, delete, paste, rewrite — the whole file is yours. This is not an "accept left/right only" tool.
- Per-conflict-block conveniences: **Take Local**, **Take Remote**, **Take Both**, **Take Base** replace the current `<<<<<<< … >>>>>>>` block; they are ordinary undoable edits, not a lock.
- The Local / Base / Remote panes highlight the lines that differ from the common ancestor (green = Local, blue = Base, amber = Remote) and scroll together as one.
- Jump between conflict blocks with the top-bar navigator, the ▲/▼ buttons, or IntelliJ's shortcuts: **F7** (next) and **Shift+F7** (previous). All four panes (Local, Base, Remote, Result) open centered on the first conflict and move together; resolving a block with Take Local/Remote/Both/Base advances to the next one automatically.
- Each side's gutter in the Local/Remote panes has IntelliJ-style actions on every conflict block: an **Accept** arrow (`»` / `«`) and an **Ignore** cross (`✗`). Once both sides are decided the block resolves automatically — accept+ignore keeps that side, accept+accept appends both in the order you accepted them, ignore+ignore keeps the Base content (when available) — so a fully decided block counts as one fewer conflict. A side with no content is auto-ignored.
- Whole-file choices: **Use Local / Use Base / Use Remote / Use Both**, plus **Reset to git's version**
- **Accept file** (⌘S / Ctrl+S) writes exactly what is in the Result editor to disk; **Accept all** accepts every file that no longer contains conflict markers.
- Optional **Stage on accept** (`git add`) toggle, off by default.

When you click **Done**, the window closes and you are back in the terminal: `git add`, then `git commit` (or `git merge --continue`). The tool never runs merge/commit/checkout on its own.

## Screenshots

**Resolving a conflict** — read-only Local / Base / Remote panes on top, the editable Result with the conflict block highlighted below; Take Local/Remote/Both/Base act on the block under the cursor (or use ▲/▼ to jump between blocks).

![Conflict view: Local, Base and Remote reference panes above an editable Result editor with the conflict block highlighted](docs/screenshots/conflict-view.png)

**After accepting** — every file resolved (✓ in the sidebar), `Stage on accept` checked so each Accept also ran `git add`, and the Result showing both sides kept from a "Take Both":

![Resolved view: all files accepted in the sidebar, Result editor showing the resolved file, footer confirming it was written and staged](docs/screenshots/resolved.png)

## Install

Requirements: Node 20+ (tested on 26), npm, git.

### npm (macOS / Linux)

```bash
npm install -g git-conflict
```

That puts `git-conflicts` and `git-changes` on your PATH. `git conflicts` and `git changes` work because git dispatches `git <word>` to the `git-<word>` executable on your PATH.

### Homebrew (macOS)

```bash
brew tap razzolim/tap
brew install git-conflict
```

### From source (dev build)

```bash
git clone https://github.com/razzolim/git-conflicts.git
cd git-conflicts
npm install
npm run build
npm link          # puts `git-conflicts` and `git-changes` on your PATH
```

> Prefer not to `npm link`? Add `/path/to/git-conflict/bin` to your PATH — the executables are `bin/git-conflicts` and `bin/git-changes`.

## Usage

```bash
$ git merge feature
CONFLICT (content): Merge conflict in src/app.ts
...
$ git conflicts            # opens the conflict resolver, blocks until you close it

$ git changes              # opens the changes diff viewer (staged / unstaged)

$ git status
$ git add <resolved files>   # skipped for files you accepted with "Stage on accept"
$ git commit                 # or: git merge --continue
```

- In a repo without conflicts, `git conflicts` prints `Nothing to resolve: no merge conflicts.` and exits 0.
- After the window closes, the launcher re-checks the index and prints what is left to do.
- **Accept** without staging leaves git's index untouched (the file stays unmerged until you `git add`). That is by design: you finish the merge yourself.

### Binary files, deleted sides, add/add

| Situation | Behaviour |
|---|---|
| Binary / non-UTF-8 file | Shown as a binary card: **Take Local / Take Base / Take Remote** copy that side's raw bytes exactly. No text editing. |
| Side deleted the file (`modify/delete`) | That pane shows *Deleted by …*. Using that side removes the file on Accept. |
| Both added (`add/add`) | No Base pane; Local and Remote still usable. |
| CRLF files | Line endings and file mode are preserved on Accept; the editor always works in LF. |
| Submodule (gitlink) conflicts | Not editable here — resolve with the git CLI. |

## `git changes` (edit + diff viewer)

`git changes` opens a separate window for the other local changes, IntelliJ-style. It is independent from `git conflicts` — the two are never mixed, and it opens whether or not there are conflicts:

- **Unstaged Changes** — working tree vs. index (untracked files appear here too).
- **Staged Changes** — index vs. `HEAD`.
- Status badges: added, modified, deleted, renamed (with the source file), copied, type-changed, untracked, conflicted.
- Selecting a file opens a **two-pane side-by-side diff** (**Before | Currently**): green = added lines, blue = modified lines, gray = deleted lines, with synchronized scrolling and **F7 / Shift+F7** (plus ▲/▼) to jump between differences. Binary files show a placeholder card.

For unstaged files the **Currently** pane is editable and auto-saves to disk (debounced). Actions work at three levels:

- **Line** — put the cursor on (or select) changed lines in Currently, then use **Accept line** (stage just those lines) or **Rollback line** (revert them to Before).
- **Block** — the Currently gutter shows `»` (accept, stage that block only) and `↶` (rollback that block) on every difference block.
- **Whole file** — **Accept file** stages everything (`git add`); **Rollback file** discards all working-tree changes (asks for confirmation).

Staged files are read-only; **Rollback file** unstages them back to `HEAD`.

## `git mergetool` integration (optional)

```gitconfig
[mergetool "gitconflict"]
    cmd = git-conflicts --mergetool "$BASE" "$LOCAL" "$REMOTE" "$MERGED"
    trustExitCode = true
[merge]
    tool = gitconflict
```

Then `git mergetool` opens the same three-pane editor for one file; Accept writes `$MERGED` and exits 0, closing without accepting exits without writing.

## Development

```bash
npm run build          # tsc (main + preload) + vite (renderer)
npm start              # build + electron .   (launch manually; run inside a conflicted repo, or pass -- --cwd <repo>)
npm test               # unit tests: git plumbing + conflict marker parser
npm run typecheck
```

Debugging tip: `git conflicts --remote-debugging-port=9222` forwards the Chromium flag to Electron, and `GIT_CONFLICT_DEVTOOLS=1` opens DevTools when launching via `npm start`.

Project layout:

```
src/
  main/       Electron main process — git CLI plumbing (git.ts), IPC, window (index.ts)
  preload/    contextBridge API (window.api)
  renderer/   React UI — App, FileList, ReferencePanes, ResultEditor, Monaco setup, styles
  shared/     types + conflict-marker parser (used by renderer and tests)
bin/
  git-conflicts   CLI launcher: conflict check → Electron → post-exit hint
test/         node:test suites (real temp git repos)
electron-builder.yml
```

### How it talks to git

| Need | Command |
|---|---|
| Repo root | `git rev-parse --show-toplevel` |
| Conflicted files + stages | `git ls-files --unmerged -z` |
| Base / Local / Remote contents | `git cat-file blob <sha>` for stages 1 / 2 / 3 |
| Stage a resolved file | `git add -A -- <path>` (only when "Stage on accept" is on) |

All git calls run in the Electron **main** process via `execFileSync` with argument arrays (never a shell). The renderer is sandboxed, has no Node access, and talks to main only through the typed `window.api` bridge.

The Result pane starts as the working-tree file (what git left on disk, including `<<<<<<<` markers). This is also what makes a restart safe: nothing is lost if you quit and run `git conflicts` again.

## Packaging

```bash
npm run dist:mac     # dmg + zip  (signing/notarization optional for local use)
npm run dist:linux   # AppImage + deb
```

Config lives in `electron-builder.yml`. The packaged app embeds its own Monaco (no CDN, works offline).

## Known limitations (v1)

- Manual editing applies to text (UTF-8) files; binary files are whole-side only.
- The packaged app bundle (dmg / AppImage) does not install a global `git conflicts` launcher yet; for now use `npm install -g git-conflict` or `brew install git-conflict`.
- Rebase conflicts work through the same index stages, but were not tested as a first-class flow.
- A conflict file that was hand-edited into malformed markers may show fewer hunks than expected; the Result editor is still fully editable.
