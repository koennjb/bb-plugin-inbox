// Experiment: the inbox as bb's sidebar thread list, so it stays
// beside whatever you're looking at. bb shows it in place of its own list
// while this plugin is enabled; Settings → Appearance → Sidebar switches back.
//
// Rows open in the Inbox page by default, or in bb's own thread view
// (Settings → Inbox → Sidebar inbox). The page drops its own inbox column while this is on screen.
import { useEffect, useRef } from "react";
import { useBbNavigate, type PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { sidebarInbox, useSidebarInbox } from "@/lib/sidebar-inbox";
import { useInbox, useInboxList, useNow, workstreamPaneProps } from "@/lib/use-workflow";
import type { InboxItem } from "@/lib/inbox";
import { COMPOSE, pagePath, parsePage, viewKey } from "@/lib/view";
import { InboxPane } from "./inbox";

const PANEL_PATH = "inbox";

export function SidebarInbox({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const navigate = useBbNavigate();
  const now = useNow();
  const inbox = useInbox();
  const { items, archivedMore, setDone, setSnoozed, projectName, loading } = inbox;
  const list = useInboxList(items, projectName, inbox.workstreams);
  const { view, openIn } = useSidebarInbox();
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => sidebarInbox.mount(), []);

  // Highlight what's open: the Inbox page's workstream column and thread, else bb's own thread route.
  const page = parsePage(view);
  const openWorkstreamId = page.workstreamId;
  const openId = view ? (page.view.kind === "thread" ? page.view.threadId : "") : activeThreadId;
  const selected =
    openId
      ? (items.find((i) => i.thread.id === openId) ?? items.find((i) => i.descendants.some((d) => d.id === openId)))
      : undefined;

  const open = (threadId: string) => {
    if (openIn === "native") navigate.toThread(threadId);
    else navigate.toPluginPanel(PANEL_PATH, { subPath: pagePath(openWorkstreamId, threadId) });
    onNavigate();
  };
  // bb's own thread view can't show a workstream, so these always open our page,
  // with the column beside whatever the page shows now.
  const openWorkstreamView = (sectionId: string) => {
    navigate.toPluginPanel(PANEL_PATH, { subPath: pagePath(sectionId, viewKey(page.view)) });
    onNavigate();
  };
  const compose = () => {
    navigate.toPluginPanel(PANEL_PATH, { subPath: pagePath(openWorkstreamId, COMPOSE) });
    onNavigate();
  };
  const markDone = (item: InboxItem, done: boolean) => void setDone(item.thread.id, done);
  const snooze = (item: InboxItem, until: number | null) => void setSnoozed(item.thread.id, until);

  return (
    <InboxPane
      items={list.visible}
      allItems={items}
      projectFilter={list.activeProject}
      onProjectFilterChange={list.setProjectFilter}
      query={list.query}
      onQueryChange={list.setQuery}
      searchRef={searchRef}
      selectedId={selected?.thread.id ?? null}
      openWorkstreamId={openWorkstreamId}
      projectName={projectName}
      now={now}
      collapsedGroups={list.collapsedGroups}
      onToggleGroup={list.toggleGroup}
      onSelect={open}
      onOpenWorkstream={openWorkstreamView}
      onSetDone={markDone}
      onSnooze={snooze}
      onCompose={compose}
      composing={false}
      loading={loading}
      archivedMore={archivedMore}
      {...workstreamPaneProps(inbox, list)}
      narrow
    />
  );
}
