# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One engineer running 5–15 coding-agent threads at once in bb, across Claude Code, Codex and opencode. They delegate work in one sentence, then return between tasks to unblock agents, review PRs and confirm what's finished.

## Product Purpose
The Inbox page is the user's home for delegated work. It replaces a single long-lived "delegation thread" that became slow and context-heavy. Each delegation starts fresh. The page answers one question at a glance: what needs me right now?

## Operating Context
- Delegation is two-step. The user writes one plain message. A cheap, fast dispatcher agent (DeepSeek Flash on opencode by default — the December `deepseek-v4p1-flash-1214-us` build) picks the project, takes a short look, chooses any provider and model itself, and starts the work with bb's own `bb thread spawn`. There are no routing rules and no custom commands. Preferences come from the user's own skills and instructions.
- Some workers orchestrate their own sub-threads. Children escalate to their parent with bb's native parent notifications and interactions. Only root threads ever reach the user.
- Status comes from native bb thread state (pending interactions, unread, running) and from the GitHub PR Status plugin. Roots and sub-agents need no special tools or prompting.

## Capabilities and Constraints
- Runs as a bb plugin nav page. It reuses bb-native components (the live thread chat, the new-thread composer, thread status glyphs, titles and actions menu) wherever they exist. The delegate input is bb's own composer, with a Dispatch/Start switch: Dispatch ignores the composer's project and model and lets the dispatcher route; Start spawns exactly what the composer shows.
- The delegate input takes pasted or dropped images (and files) and hands them to the delegation, so the thread that does the work receives them as real attachments. Skills picked in it reach the dispatcher as plain text, and it is told to keep them at the start of the worker's prompt.
- Tracks every non-hidden root thread across projects. Sub-threads roll up under their root.
- "Needs you" means a pending question or approval on a root, a non-draft PR in a root's tree, or a root that finished with an unread reply.
- Snooze (right-click a thread, Snooze): pick a preset (later today, this evening, tomorrow morning, next week) or a date and time. The thread leaves Needs you, In progress and Done and sits in a collapsed Snoozed section, soonest wake first, with its wake time on the row. A snooze hides everything, new questions included, because you chose the time. At that time the thread returns to Needs you at the top (unless it is running, then In progress) and stays there until you act on it. "Wake now", "Snooze again" and Mark done are all available on the snoozed thread. Snoozing a done thread reopens it. Snoozed threads aren't pinned or grouped into workstreams while they wait.

## Product Principles
- Scan first: one line of meaning per item. Detail lives in the selected item, not the list.
- Native over novel: answer questions in bb's own chat, not in a custom reply UI.
- Only roots interrupt the user. Children are visible but never demanding.
- Fresh context per delegation, routed to the right model size.

## Accessibility & Inclusion
Keyboard navigation through the inbox; host focus rings; host contrast tokens in light and dark themes.
