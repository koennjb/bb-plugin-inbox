// Glyphs bb doesn't ship, registered under our own names (Lucide artwork).
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";

const svg = (paths: string[]) =>
  function Glyph({ className }: { className?: string }) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={className}
      >
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  };

export const ICON = {
  send: "inbox/send",
  arrowRight: "inbox/arrow-right",
  panelRight: "inbox/panel-right",
  tree: "inbox/tree",
  refresh: "inbox/refresh",
} as const;

export function registerWorkflowIcons(app: PluginAppBuilder) {
  app.experimental_icons.register({
    name: ICON.send,
    component: svg([
      "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",
      "m21.854 2.147-10.94 10.939",
    ]),
  });
  app.experimental_icons.register({ name: ICON.arrowRight, component: svg(["M5 12h14", "m12 5 7 7-7 7"]) });
  app.experimental_icons.register({
    name: ICON.tree,
    component: svg(["M21 12h-8", "M21 6H8", "M21 18h-8", "M3 6v4c0 1.1.9 2 2 2h3", "M3 10v6c0 1.1.9 2 2 2h3"]),
  });
  app.experimental_icons.register({
    name: ICON.refresh,
    component: svg([
      "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
      "M21 3v5h-5",
      "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
      "M8 16H3v5",
    ]),
  });
  app.experimental_icons.register({
    name: ICON.panelRight,
    component: svg(["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M15 3v18"]),
  });
}
