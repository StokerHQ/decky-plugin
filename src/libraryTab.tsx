import { routerHook } from "@decky/api";
import { Patch, afterPatch, findInReactTree, gamepadTabbedPageClasses, replacePatch, wrapReactType } from "@decky/ui";
import { ReactElement } from "react";

import { COLLECTION } from "./shortcuts";

/** The library's tab id for the Stoker tab, and the tab it goes after. */
const TAB_ID = "stoker";
const AFTER_TAB = "Installed";

/** A tab of Steam's library page, as the page's own list holds them. */
interface SteamTab {
  id: string;
  title: string;
  content: ReactElement;
  footer?: Record<string, unknown>;
  renderTabAddon?: () => ReactElement;
}

/** React's hook dispatcher inside Steam's client, whichever internals name this React version uses. */
function dispatcher(): { useMemo: (fn: () => unknown, deps: unknown[]) => unknown } {
  const react = (window as unknown as { SP_REACT: Record<string, any> }).SP_REACT;
  return (
    react.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED?.ReactCurrentDispatcher?.current ??
    Object.values(react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ?? {}).find((p: any) => p?.useEffect)
  );
}

/** Steam's own game grid, as the All Games tab renders it; found once. */
let Grid: any;

/**
 * The library page's tab list with a Stoker tab added after Installed: Steam's own game grid over the Stoker
 * collection, so it sorts, filters and moves with the controller as every other tab does. The list is the value of a
 * `useMemo` in the library page; `deps` are its inputs, the sorting state among them.
 */
function withStokerTab(original: unknown, deps: unknown[]): unknown {
  const nested = Array.isArray(original) && Array.isArray(original[0]);
  const tabs = (nested ? (original as unknown[])[0] : original) as SteamTab[];
  if (!Array.isArray(tabs) || tabs.some((t) => t?.id === TAB_ID)) return original;

  const template = tabs.find((t) => t?.id === "AllGames");
  if (!template) return original;

  Grid ??= findInReactTree(template.content, (e: any) => e?.type?.toString?.().includes("Library_FilteredByHeader"))?.type;
  // No tab without games in it: nobody is signed in to Stoker, or their library has nothing this Deck plays.
  const collection = collectionStore.GetUserCollectionsByName(COLLECTION)[0];
  if (!Grid || !collection || collection.allApps.length === 0) return original;

  const [eSortBy, setSortBy, showSortingContextMenu] = deps;
  const grid = <Grid collection={collection} eSortBy={eSortBy} setSortBy={setSortBy} showSortingContextMenu={showSortingContextMenu} />;
  const Context = (template.content.type as any)?._context;

  const tab: SteamTab = {
    id: TAB_ID,
    title: "Stoker",
    footer: { ...(template.footer ?? {}) },
    content: Context ? <Context.Provider value={{ label: "Stoker" }}>{grid}</Context.Provider> : grid,
    renderTabAddon: () => <span className={gamepadTabbedPageClasses.TabCount}>{collection.visibleApps.length}</span>,
  };

  const at = tabs.findIndex((t) => t?.id === AFTER_TAB);
  const patched = [...tabs];
  patched.splice(at >= 0 ? at + 1 : patched.length, 0, tab);

  return nested ? [patched, ...(original as unknown[]).slice(1)] : patched;
}

/**
 * Adds the Stoker tab to Steam's library page, beside Installed, Favorites and Collections. Steam has no interface
 * for a plugin's tab, so this patches the page: the library component's `useMemo` that builds its tab list is given
 * the list with Stoker's tab in it, for the one render the patch wraps. Returns what removes it.
 */
export function patchLibrary(): () => void {
  let inner: Patch | undefined;
  let patchedType: unknown;

  const route = routerHook.addPatch("/library", (props: { children: ReactElement }) => {
    afterPatch(props.children, "type", (_: unknown[], outer: any) => {
      if (!outer?.type) return outer;

      afterPatch(outer, "type", (_args: unknown[], page: any) => {
        if (!page?.type) return page;

        if (patchedType) {
          page.type = patchedType;
          return page;
        }

        const render = page.type.type;
        wrapReactType(page);
        inner = replacePatch(page.type, "type", (args: unknown[]) => {
          const hooks = dispatcher();
          const useMemo = hooks.useMemo;
          hooks.useMemo = (fn, deps) => useMemo(() => withStokerTab(fn(), deps), deps);
          try {
            return render(...args);
          } finally {
            hooks.useMemo = useMemo;
          }
        });
        patchedType = page.type;
        return page;
      });

      return outer;
    });

    return props;
  });

  return () => {
    inner?.unpatch();
    routerHook.removePatch("/library", route);
  };
}
