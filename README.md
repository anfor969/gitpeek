# gitpeek

A small extension for Cursor / VS Code that shows the **changed files of a commit or of the current branch** as a clean list in the Source Control sidebar, instead of one big multi-file diff tab.

- Pick a source: a commit (right-click it in the Source Control **Graph**), the current **branch vs. main** (like a local PR review), or any commit by hash.
- See the changed files as a tree or a flat list, with `A / M / D / R` status, colored `+n −n`, and a "viewed" checkbox plus progress.
- Click a file to open its diff in a single preview tab (double-click to keep it open). `Alt+]` / `Alt+[` go to the next / previous file.
- Stacked branches: pick any branch as the base of the current one (click the base in the header, or Change Base Branch...). The closest ancestor branch is suggested; the choice is remembered per branch.
- Follows rewritten history: after a rebase, amend or force push the shown commit is matched to its replacement; the list refreshes when `HEAD` moves.

## Install

```sh
npm install
npm run package              # builds gitpeek-<version>.vsix
cursor --install-extension gitpeek-0.1.0.vsix
```

The Graph context-menu entry ("Show Changed Files in gitpeek") uses a **proposed VS Code API**, so the extension has to be allowed explicitly. Add this to `argv.json` (`Preferences: Configure Runtime Arguments`) and restart the editor completely:

```jsonc
"enable-proposed-api": ["local.gitpeek"]
```

Without it everything else works; pick the source with the "Change Source" button in the view header instead.

Because of the proposed API the extension cannot be published to the Marketplace; it is meant to be installed from a `.vsix`.

## Development

```sh
npm install
npm run watch                # esbuild in watch mode
```

Press `F5` (the "Run gitpeek" launch config passes `--enable-proposed-api`). Type-check with `npm run typecheck`.

Layout: `src/git.ts` (git CLI), `src/source.ts` (sources and pickers), `src/model.ts` (state and rows), `src/view.ts` (webview host), `media/webview.{js,css}` (UI), `src/extension.ts` (commands).

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `gitpeek.baseBranch` | `""` | Base for "branch vs base". Empty = auto (`origin/HEAD`, `main`, `master`). |
| `gitpeek.openInNewTab` | `false` | Open every diff in a new tab instead of one preview tab. |
| `gitpeek.view.mode` | `tree` | `tree` or `list`. |
| `gitpeek.viewed.enabled` | `true` | Show "viewed" checkboxes and progress. |
| `gitpeek.viewed.markOnOpen` | `false` | Mark a file as viewed when its diff is opened. |
| `gitpeek.commits.pageSize` | `50` | Number of recent commits in the source picker. |

## License

MIT
