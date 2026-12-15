// A card of a row's PRs, shown on hover: each PR's title, state, repo and
// number, and lines changed, each one a link to GitHub. bb has no hover card
// for plugins, so this is a small one, rendered into the page body (the inbox
// row is a button, and links can't sit inside one).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { PullRequest } from "@/lib/pull-requests";
import { useRefreshButton } from "@/lib/use-workflow";
import { prState, PrStateIcon, RefreshPrsButton } from "./inbox";

const OPEN_DELAY = 300;
const CLOSE_DELAY = 150;
const CARD_WIDTH = 360;
const GAP = 6;

/** "owner/name" from a PR URL. */
const repoOf = (url: string) => url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\//)?.[1] ?? "";

export function PrHoverCard({
  prs,
  tree,
  children,
}: {
  prs: readonly PullRequest[];
  /** The threads these PRs came from, for the refresh button. */
  tree: readonly PluginSidebarThread[];
  children: ReactNode;
}) {
  const { refreshing, refresh } = useRefreshButton(tree);
  // Touch screens have no hover, and a tap on the row opens the thread, which lists them.
  const touch = usePointerCoarse();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const later = useCallback((next: boolean, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), ms);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Below the badge, right-aligned to it; above when there's no room below.
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const height = 44 + prs.length * 52;
    const above = r.bottom + GAP + height > window.innerHeight && r.top - GAP - height > 0;
    const left = Math.max(8, Math.min(r.right - CARD_WIDTH, window.innerWidth - CARD_WIDTH - 8));
    setPos({ top: above ? r.top - GAP : r.bottom + GAP, left, above });
  }, [open, prs.length]);

  // Close when the list scrolls out from under it.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [open]);

  return (
    <span
      ref={anchor}
      className="ml-auto inline-flex shrink-0"
      onMouseEnter={() => (touch ? undefined : later(true, OPEN_DELAY))}
      onMouseLeave={() => later(false, CLOSE_DELAY)}
    >
      {children}
      {open && pos
        ? createPortal(
            <div
              role="dialog"
              aria-label="Pull requests"
              onMouseEnter={() => later(true, 0)}
              onMouseLeave={() => later(false, CLOSE_DELAY)}
              // Clicks here are for the links, not the row underneath.
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "fixed z-50 flex flex-col rounded-xl border border-[var(--border-seam)] bg-popover p-1 text-popover-foreground shadow-lg",
                "animate-in fade-in-0 zoom-in-95 duration-100",
              )}
              style={{
                width: CARD_WIDTH,
                left: pos.left,
                top: pos.top,
                transform: pos.above ? "translateY(-100%)" : undefined,
              }}
            >
              {prs.map((pr) => {
                const state = prState(pr);
                return (
                  <a
                    key={pr.url}
                    href={pr.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <span className="truncate text-[13px] font-medium text-foreground">{pr.title}</span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <PrStateIcon pr={pr} />
                      <span style={{ color: `var(${state.color})` }}>{state.label}</span>
                      <span className="min-w-0 truncate">{repoOf(pr.url)}</span>
                      <span className="shrink-0 tabular-nums">#{pr.number}</span>
                      {pr.additions !== undefined && pr.deletions !== undefined ? (
                        <span className="ml-auto shrink-0 tabular-nums">
                          <span className="text-[var(--success)]">+{pr.additions}</span>{" "}
                          <span className="text-[var(--destructive-text)]">−{pr.deletions}</span>
                        </span>
                      ) : null}
                    </span>
                  </a>
                );
              })}
              <div className="flex justify-end border-t border-[var(--border-seam)] px-1 pt-1">
                <RefreshPrsButton refreshing={refreshing} onRefresh={refresh} label />
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
