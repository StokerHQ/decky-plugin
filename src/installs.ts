import { toaster } from "@decky/api";

import { invoke } from "./bridge";
import { stokerGame } from "./shortcuts";

/** Games whose install was asked for and not yet answered, so a button pressed again queues nothing twice. */
const asked = new Set<number>();

async function install(appId: number): Promise<void> {
  const game = stokerGame(appId);
  if (!game || asked.has(appId)) return;

  if (!game.buildId) {
    toaster.toast({ title: game.name, body: "Stoker has no build of it this Deck can play." });
    return;
  }

  asked.add(appId);
  try {
    await invoke("enqueueInstall", { buildId: game.buildId });
    toaster.toast({ title: game.name, body: "Downloading with Stoker" });
  } catch (e) {
    toaster.toast({ title: game.name, body: `Not installed: ${(e as Error).message}` });
  } finally {
    asked.delete(appId);
  }
}

/**
 * Takes Steam's Install button for Stoker's shortcuts: Steam's game page calls `Installs.OpenInstallWizard` with the
 * apps to install, which for a shortcut does nothing in Steam. A Stoker game is queued in Stoker's downloads instead;
 * any other app goes to Steam's wizard as before. Returns what puts Steam's back.
 */
export function patchInstalls(): () => void {
  const installs = SteamClient.Installs;
  const original = installs.OpenInstallWizard;

  installs.OpenInstallWizard = function (appIds: number[], ...rest: unknown[]) {
    const ours = appIds.filter((id) => stokerGame(id));
    for (const id of ours) void install(id);

    const theirs = appIds.filter((id) => !stokerGame(id));
    if (theirs.length > 0 || ours.length === 0) return original.call(installs, theirs, ...rest);
    return Promise.resolve();
  };

  return () => {
    installs.OpenInstallWizard = original;
  };
}
