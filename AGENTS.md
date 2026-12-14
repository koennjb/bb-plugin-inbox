# Working on this repo

Inbox is a public bb plugin. People install it straight from `main`
(`bb plugin install https://github.com/koennjb/bb-plugin-inbox`), so whatever
lands on `main` ships to them. Keep `main` working and its history accurate.

## Branches and commits

- Work on a feature branch, never directly on `main`. Rebase it on the latest
  `origin/main` before it lands.
- Land changes through a pull request, opened as a draft until it's ready.
- Never force-push `main` or rewrite history that's already on it.
- Commit messages say what changed for the user, in the imperative ("Select
  several inbox threads…"). Before a branch lands, make sure they still
  describe the final code; squash or reword commits that were never pushed.
- Don't commit build output (`dist/`), `node_modules/` or secrets.

## Before anything lands

```sh
npx tsc -p .              # typecheck
node --test lib/*.test.ts # unit tests
bb plugin build .         # the bundle bb installs
```

Then try the change in bb itself: `bb plugin dev .` rebuilds and reloads on
every save. Typecheck and tests don't show you what a user sees.

## Code

- Rules that decide what shows where (grouping, pins, workstreams, selection)
  are pure functions in `lib/`, with tests beside them. Keep UI components thin
  and put new rules there too.
- Use bb's own actions and UI from `@get-bb/plugin-sdk` where they exist,
  rather than reimplementing them. `bb plugin types` keeps the SDK pinned to
  the running bb.
- Update the README when user-visible behaviour changes.
