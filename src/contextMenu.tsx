import { toaster } from "@decky/api";
import {
  ConfirmModal,
  MenuItem,
  Patch,
  afterPatch,
  fakeRenderComponent,
  findInReactTree,
  findInTree,
  findModuleByExport,
  showModal,
} from "@decky/ui";
import { ReactElement } from "react";

import { invoke } from "./bridge";
import { markUninstalled, stokerGame } from "./shortcuts";

const ITEM_KEY = "stoker-uninstall";

/** Steam's game context menu component - what its game page's gear button and a game's Options menu open. */
function libraryContextMenu(): any {
  const module = findModuleByExport((e: any) => e?.toString && e.toString().includes("().LibraryContextMenu"));
  const component = Object.values(module ?? {}).find((sibling: any) => sibling?.toString?.().includes("navigator:"));
  return component ? fakeRenderComponent(component as any).type : null;
}

/** Whether these are a game's menu entries rather than another context menu's: one of them starts the game. */
function isGameMenu(items: unknown): boolean {
  return Array.isArray(items) && !!findInReactTree(items, (x: any) => x?.props?.onSelected?.toString().includes("launchSource"));
}

/** The app a menu is open for, as Steam's own entries carry it. */
function appIdOf(component: any, items: unknown[]): number | undefined {
  return component?._owner?.pendingProps?.overview?.appid
    ?? (findInTree(items, (x: any) => x?.app?.appid, { walkable: ["props", "children"] }) as any)?.app?.appid;
}

function confirmUninstall(appId: number): void {
  const game = stokerGame(appId);
  const buildId = game?.install?.buildId;
  if (!game || !buildId) return;

  showModal(
    <ConfirmModal
      strTitle={`Uninstall ${game.name}`}
      strDescription="Its files are deleted from this Deck. Saves Stoker keeps in your cloud stay there."
      strOKButtonText="Uninstall"
      onOK={async () => {
        try {
          await invoke("uninstall", { buildId });
          markUninstalled(appId);
          toaster.toast({ title: game.name, body: "Uninstalled" });
        } catch (e) {
          toaster.toast({ title: game.name, body: `Not uninstalled: ${(e as Error).message}` });
        }
      }}
    />,
  );
}

/** Puts Stoker's Uninstall into a game's menu, before Properties, for an installed Stoker game; once. */
function addItem(items: ReactElement[], appId: number | undefined): void {
  const existing = items.findIndex((x) => x?.key === ITEM_KEY);
  if (existing >= 0) items.splice(existing, 1);
  if (appId === undefined || !stokerGame(appId)?.install?.buildId) return;

  const properties = items.findIndex((item) => findInReactTree(item, (x: any) => x?.onSelected?.toString().includes("AppProperties")));
  items.splice(properties >= 0 ? properties : items.length, 0, (
    <MenuItem key={ITEM_KEY} onSelected={() => confirmUninstall(appId)}>Uninstall</MenuItem>
  ));
}

/**
 * Adds Uninstall to the menu of an installed Stoker game. Steam offers no uninstall for a shortcut - only removing
 * it from the library, which would leave Stoker's files on the Deck. Patches Steam's game context menu, as other
 * plugins add their entries to it. Returns what removes it.
 */
export function patchContextMenu(): () => void {
  const Menu = libraryContextMenu();
  if (!Menu) return () => undefined;

  let inner: Patch | undefined;
  const outer = afterPatch(Menu.prototype, "render", (_: unknown[], component: any) => {
    if (!inner) {
      inner = afterPatch(component, "type", (_args: unknown[], rendered: any) => {
        afterPatch(rendered.type.prototype, "render", (_r: unknown[], menu: any) => {
          const items = menu?.props?.children?.[0];
          if (isGameMenu(items)) addItem(items, appIdOf(component, items));
          return menu;
        });
        afterPatch(rendered.type.prototype, "shouldComponentUpdate", ([next]: any[], update: boolean) => {
          if (update === true && isGameMenu(next?.children)) addItem(next.children, appIdOf(component, next.children));
          return update;
        });
        return rendered;
      });
    } else if (isGameMenu(component?.props?.children)) {
      addItem(component.props.children, appIdOf(component, component.props.children));
    }
    return component;
  });

  return () => {
    outer.unpatch();
    inner?.unpatch();
  };
}
