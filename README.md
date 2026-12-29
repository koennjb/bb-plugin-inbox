# Inbox

A [bb](https://getbb.app) plugin for delegating work and keeping track of it.

Describe a task in one sentence. A cheap, fast dispatcher agent picks the
project, provider and model, and starts the work as a normal bb thread. The
inbox then shows every root thread in three sections: **Needs you**, **In
progress** and **Done**.

![A one-sentence task goes to a dispatcher agent, which starts threads that show up in the inbox under Needs you, In progress and Done](.github/how-it-works.svg)

## Install

Requires bb 0.50 or later.

```sh
bb plugin install https://github.com/koennjb/bb-plugin-inbox --yes
```

Then open **Inbox** in bb's sidebar.

The dispatcher runs on opencode with the December DeepSeek Flash build
(`deepseek-v4p1-flash-1214-us`) by default. If you don't
use that provider, pick another one under **Settings → Inbox → Dispatcher**
before your first task. If a saved dispatcher model is later removed from its
provider's catalog, Inbox updates it to the current default (or another valid
model from that provider) the next time it loads or dispatches. PR status needs
the `gh` CLI, signed in.

## How it works

- **New task** (⌘⌥N): write what needs doing in bb's own composer, so skills,
  @-mentions, attachments and voice work as they do in a thread, and so does any
  composer plugin you use. Optionally pick a workstream. **Dispatch** hands it to
  the dispatcher, which picks the project and model and hands off with
  `bb thread spawn`; the composer's project and model pickers don't apply then.
  **Start** skips the dispatcher and starts exactly what the composer shows.
- **Needs you**: a thread with a question, an approval or an unread reply. It
  stays here until you reply, mark it done (⌘⌥E) or archive it. Sub-threads roll
  up under their root and never interrupt you.
- **Done** is only what you mark done. A merged PR doesn't move a thread, and a
  new reply brings it back.
- **Workstreams** group threads by what they're for. They are bb's own thread
  sections, so `bb thread section` manages them too. The layers button switches
  the inbox to one row per workstream; the **Board** page shows them as cards.
- **Snooze**: right-click a thread and pick **Snooze**: later today, this
  evening, tomorrow morning, next week, or a date and time. It waits in a
  collapsed **Snoozed** section and comes back under Needs you at that time.
- **Select several**: right-click a thread and pick **Select more**, or
  ⌘/Ctrl-click it. While selecting, a click ticks a row and Shift-click ticks a
  range. The bar at the bottom marks them done, archives them, or under **…**
  reopens, moves them to a workstream, marks them read, pins or deletes them.
  Right-clicking a ticked row offers the same. Esc clears the selection.
- **Pull requests**: each row shows the PRs its thread opened and their state
  (open, queued in a merge queue, draft, merged or closed). A queued PR isn't
  counted as ready for review.
  States are cached (a minute for open PRs, longer for merged or closed ones),
  so to check GitHub now, click **Refresh** in the card you get when hovering
  a row's PRs, use the refresh button on a thread's Pull requests card, or
  right-click the row → **Refresh pull requests**.
- **Sidebar inbox**: the inbox can replace bb's sidebar thread list, under
  Settings → Appearance → Sidebar.

## Dispatcher prompt

The dispatcher's provider, model and instructions are editable under
**Settings → Inbox → Dispatcher**. The default instructions are
`DEFAULT_DISPATCHER_INSTRUCTIONS` in [server.ts](server.ts); edit the model
guidance there to match the models you use.

## Shortcuts

| Keys | Action |
| --- | --- |
| ⌘⌥N | New task |
| ⌘⌥J / ⌘⌥K | Next / previous inbox item |
| ⌘⌥E | Mark done |
| ⌘⌥B | Show or hide the inbox |
| ⌘⌥F | Search the inbox |

**Inbox: Refresh pull requests of selected item** has no default keys; bind
one in bb's Keyboard settings. All are rebindable there.

## Develop

```sh
npm install
bb plugin dev .
```

`bb plugin dev` rebuilds and reloads the plugin on every save.
