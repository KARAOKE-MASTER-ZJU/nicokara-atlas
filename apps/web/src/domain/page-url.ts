import { reviewTabs, type ReviewTab } from "./review/queue.ts";

const paths = {
  library: "/",
  favorites: "/favorites",
  status: "/status",
  review: "/review",
  subscriptions: "/subscriptions",
  import: "/import",
  users: "/users",
} as const;
export type View = keyof typeof paths;
export interface PageRoute {
  view: View;
  tab?: ReviewTab;
}

export function pagePath({ view, tab }: PageRoute) {
  return view === "review" && tab ? paths.review + "/" + tab : paths[view];
}

export function pageAt(pathname: string): PageRoute {
  const path = pathname.replace(/\/+$/, "") || "/";
  for (const view of Object.keys(paths) as View[])
    if (paths[view] === path) return { view };
  const tab = reviewTabs.find(
    ({ id }) => pagePath({ view: "review", tab: id }) === path,
  );
  return tab ? { view: "review", tab: tab.id } : { view: "library" };
}
