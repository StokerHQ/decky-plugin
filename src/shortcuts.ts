import { callable } from "@decky/api";

import { invoke } from "./bridge";

/** A game in the player's library this Deck can play, as the launcher's `library` call answers it. */
export interface LibraryGame {
  gameId: string;
  name: string;
  steamAppId?: number;
  platform?: string;
  buildId?: string;
  art: string[];
  install?: {
    buildId: string;
    executable?: string;
    workingDirectory?: string;
    proton?: boolean;
    error?: string;
  };
}

interface Library {
  launcher: string;
  games: LibraryGame[];
}

/** What the plugin keeps per game: its shortcut, and whether its artwork is set. Kept by the backend. */
interface Kept {
  appId: number;
  art?: boolean;
  /** The icon file the shortcut names, once written: Steam shows it in its download status and lists. */
  icon?: string;
}

const loadKept = callable<[], Record<string, Kept>>("load_shortcuts");
const saveKept = callable<[shortcuts: Record<string, Kept>], void>("save_shortcuts");
const saveIcon = callable<[gameId: string, base64: string], string>("save_icon");

/** Platforms a shortcut can start through Steam: natively, or through Steam's Proton. */
const SHORTCUT_PLATFORMS = new Set(["Linux", "Windows"]);

/** Steam's custom artwork slots for Stoker's art kinds. */
const ASSET_TYPES: Record<string, number> = { capsule: 0, hero: 1, logo: 2, header: 3 };

/** Steam's `display_status` for an app that is not installed: the game page shows Install. */
const NOT_INSTALLED = 9;

/** The compatibility tool a Windows build's shortcut runs through. */
const PROTON = "proton_experimental";

/** A word for a shell command line, the way Steam splits launch options. */
function quote(word: string): string {
  return /^[A-Za-z0-9_\-./:=]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

function launchOptions(launcher: string, game: LibraryGame): string {
  const words = [launcher, "play", game.gameId, "--title", game.name];
  if (game.steamAppId) words.push("--app-id", String(game.steamAppId));
  return `${words.map(quote).join(" ")} -- %command%`;
}

/** The directory a path is in. */
function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

/**
 * Makes Steam's shortcuts match the player's library: one per game this Deck can play, its artwork from the server,
 * an installed one set to start through `stoker-launcher play … -- %command%` (Windows builds through Steam's Proton),
 * one not installed shown with Steam's Install button. Shortcuts of games no longer in the library go. Only shortcuts
 * this plugin made are touched.
 */
export async function syncShortcuts(): Promise<{ added: number; removed: number; total: number }> {
  const library = await invoke<Library>("library");
  const kept = (await loadKept()) ?? {};
  const playable = library.games.filter((g) => g.install || (g.platform && SHORTCUT_PLATFORMS.has(g.platform)));
  let added = 0;
  let removed = 0;

  for (const game of playable) {
    let entry = kept[game.gameId];

    if (!entry || !appStore.GetAppOverviewByAppID(entry.appId)) {
      const appId = await SteamClient.Apps.AddShortcut(game.name, library.launcher, folderOf(library.launcher), "");
      entry = kept[game.gameId] = { appId };
      added++;
    }

    configure(entry.appId, game, library.launcher);

    if (!entry.art) {
      entry.art = await setArtwork(entry.appId, game);
    }

    if (!entry.icon && game.art.includes("capsule")) {
      entry.icon = await setIcon(entry.appId, game);
    }
    if (entry.icon) SteamClient.Apps.SetShortcutIcon(entry.appId, entry.icon);
  }

  const listed = new Set(playable.map((g) => g.gameId));
  for (const [gameId, entry] of Object.entries(kept)) {
    if (listed.has(gameId)) continue;
    SteamClient.Apps.RemoveShortcut(entry.appId);
    delete kept[gameId];
    removed++;
  }

  await saveKept(kept);
  byApp = new Map(playable.map((g) => [kept[g.gameId].appId, g]));
  notInstalled = new Set(playable.filter((g) => !g.install?.executable).map((g) => kept[g.gameId].appId));
  showInstallState();
  await keepCollection(new Set(Object.values(kept).map((e) => e.appId)));

  return { added, removed, total: playable.length };
}

/**
 * Takes every shortcut the plugin made out of Steam's library, and empties the Stoker collection: nobody is signed
 * in, so there is no library to show - and another player signing in on this Deck sees theirs, not the last one's.
 * Installed games stay on the Deck; the next sign-in that owns them shows them installed again.
 */
export async function removeShortcuts(): Promise<void> {
  const kept = (await loadKept()) ?? {};
  for (const entry of Object.values(kept)) SteamClient.Apps.RemoveShortcut(entry.appId);
  await saveKept({});

  byApp = new Map();
  notInstalled = new Set();
  written.clear();
  await keepCollection(new Set());
}

function configure(appId: number, game: LibraryGame, launcher: string): void {
  SteamClient.Apps.SetShortcutName(appId, game.name);

  const install = game.install;
  if (install?.executable) {
    SteamClient.Apps.SetShortcutExe(appId, quote(install.executable));
    SteamClient.Apps.SetShortcutStartDir(appId, quote(install.workingDirectory ?? folderOf(install.executable)));
    SteamClient.Apps.SpecifyCompatTool(appId, install.proton ? PROTON : "");
    SteamClient.Apps.SetShortcutLaunchOptions(appId, launchOptions(launcher, game));
  } else {
    SteamClient.Apps.SetShortcutExe(appId, quote(launcher));
    SteamClient.Apps.SetShortcutStartDir(appId, quote(folderOf(launcher)));
    SteamClient.Apps.SpecifyCompatTool(appId, "");
    SteamClient.Apps.SetShortcutLaunchOptions(appId, "");
  }
}

/**
 * A shortcut's icon, from the game's capsule art: Steam takes a shortcut's icon only from a file, so the backend
 * writes one, and answers its path - or undefined when the art could not be had.
 */
async function setIcon(appId: number, game: LibraryGame): Promise<string | undefined> {
  try {
    const image = await invoke<{ base64?: string }>("artwork", { gameId: game.gameId, kind: "capsule" });
    if (!image.base64) return undefined;
    const path = await saveIcon(game.gameId, image.base64);
    SteamClient.Apps.SetShortcutIcon(appId, path);
    return path;
  } catch {
    return undefined;
  }
}

async function setArtwork(appId: number, game: LibraryGame): Promise<boolean> {
  let all = true;

  for (const kind of game.art) {
    const assetType = ASSET_TYPES[kind];
    if (assetType === undefined) continue;

    try {
      const image = await invoke<{ mime?: string; base64?: string }>("artwork", { gameId: game.gameId, kind });
      if (image.base64) await SteamClient.Apps.SetCustomArtworkForApp(appId, image.base64, "png", assetType);
    } catch {
      all = false;
    }
  }

  return all;
}

/** The Steam collection the plugin's shortcuts are gathered in, under the library's Collections. */
export const COLLECTION = "Stoker";

/** Makes the Stoker collection hold exactly the plugin's shortcuts; made the first time it is needed. */
async function keepCollection(appIds: Set<number>): Promise<void> {
  let collection = collectionStore.GetUserCollectionsByName(COLLECTION)[0];
  if (!collection) {
    collection = collectionStore.NewUnsavedCollection(COLLECTION, undefined, []);
    await collection.Save();
  }

  const present = new Set(collection.allApps.map((a) => a.appid));
  const add = [...appIds].filter((id) => !present.has(id)).map((id) => appStore.GetAppOverviewByAppID(id)).filter((a): a is SteamAppOverview => a !== null);
  const remove = collection.allApps.filter((a) => !appIds.has(a.appid));
  if (add.length === 0 && remove.length === 0) return;

  const editable = collection.AsDragDropCollection();
  if (add.length > 0) editable.AddApps(add);
  if (remove.length > 0) editable.RemoveApps(remove);
  await collection.Save();
}

/** The game each of the plugin's shortcuts is, as of the last sync. */
let byApp = new Map<number, LibraryGame>();

/** The Stoker game a Steam app id is a shortcut of, or undefined for any other app. */
export function stokerGame(appId: number): LibraryGame | undefined {
  return byApp.get(appId);
}

/** The shortcut of the game a build belongs to, as of the last sync. */
export function appForBuild(buildId: string): number | undefined {
  for (const [appId, game] of byApp) if (game.buildId === buildId || game.install?.buildId === buildId) return appId;
  return undefined;
}

/** The shortcuts of games not installed here, which Steam would otherwise show as ready to play. */
let notInstalled = new Set<number>();

/**
 * Shows a shortcut's game as not installed at once - after Stoker uninstalled it - rather than when the next sync
 * gets to it, which leaves Steam's Play on the page in between.
 */
export function markUninstalled(appId: number): void {
  const game = byApp.get(appId);
  if (game) game.install = undefined;
  notInstalled.add(appId);
  showInstallState();
}

/** Steam's `display_status` while Stoker downloads a game, and how far along it is. */
interface Downloading {
  status: number;
  percent: number;
  bytes: number;
  totalBytes: number;
  remainingSeconds: number;
}

/** Shortcuts whose game Stoker is downloading, from the launcher's `downloads` events. */
const downloading = new Map<number, Downloading>();

/** Steam's display statuses for a download: running, paused, queued. */
const DOWNLOADING = 7;
const DOWNLOAD_PAUSED = 22;
const DOWNLOAD_QUEUED = 23;

/** A download item as the launcher's `downloads` topic carries it. */
export interface DownloadState {
  id: string;
  buildId: string;
  tool?: string;
  state: string;
  bytes?: number;
  totalBytes?: number;
  done?: number;
  total?: number;
  remainingSeconds?: number;
  bytesPerSecond?: number;
  diskBytesPerSecond?: number;
  written?: number;
  error?: string;
  finishedAt?: string;
}

/** The launcher's download queue as last pushed. */
let queue: DownloadState[] = [];

/** Stoker's game downloads in the given states (`Running`, `Paused`, `Queued`). */
export function stokerDownloads(...states: string[]): DownloadState[] {
  return queue.filter((item) => !item.tool && states.includes(item.state));
}

/** Stoker's game downloads in queue order, each with the shortcut of its game. */
export function stokerQueue(): { appId: number; item: DownloadState }[] {
  return queue.flatMap((item) => {
    const appId = item.tool ? undefined : appForBuild(item.buildId);
    return appId === undefined ? [] : [{ appId, item }];
  });
}

/** Each download's state as last seen, to tell an install that just finished from one that finished long ago. */
const lastState = new Map<string, string>();

/** Takes the launcher's download queue into the shortcuts' install state. */
export function trackDownloads(items: DownloadState[]): void {
  queue = items;
  downloading.clear();

  for (const item of items) {
    if (item.tool) continue;
    const appId = appForBuild(item.buildId);
    const was = lastState.get(item.id);
    lastState.set(item.id, item.state);
    if (appId === undefined) continue;

    // Installed just now: shown so at once, rather than when the sync the install sets off has run. A download that
    // finished before - its game may have been uninstalled since - says nothing about the game now.
    if (item.state.startsWith("Completed") && was !== undefined && !was.startsWith("Completed")) {
      notInstalled.delete(appId);
      continue;
    }

    const status = item.state === "Running" ? DOWNLOADING : item.state === "Paused" ? DOWNLOAD_PAUSED : item.state === "Queued" ? DOWNLOAD_QUEUED : null;
    if (status === null) continue;

    const fraction = item.totalBytes ? (item.bytes ?? 0) / item.totalBytes : item.total ? (item.done ?? 0) / item.total : 0;
    downloading.set(appId, {
      status,
      percent: Math.round(fraction * 100),
      bytes: item.bytes ?? 0,
      totalBytes: item.totalBytes ?? 0,
      remainingSeconds: item.remainingSeconds === undefined ? -1 : Math.round(item.remainingSeconds),
    });
  }

  showInstallState();
}

/** The client data Steam should hold for one of the plugin's shortcuts, or null to leave Steam's. */
function clientDataFor(appId: number): SteamPerClientData | null {
  if (!notInstalled.has(appId)) return null;
  const shown = downloading.get(appId);

  return {
    clientid: "0",
    client_name: "",
    display_status: shown?.status ?? NOT_INSTALLED,
    status_percentage: shown?.percent ?? 0,
    installed: false,
    is_available_on_current_platform: true,
  };
}

/**
 * Makes Steam hold Stoker's state for the plugin's shortcuts at the moment it sets its own, rather than after: an
 * app overview's `SetPerClientData` (where Steam writes what it knows of an app) gets Stoker's install state after
 * Steam's, so the page never draws Steam's "installed" for a game that is not. Returns what puts Steam's back.
 */
export function patchSteamState(): () => void {
  const sample = appStore.allApps[0];
  const overviews = sample ? Object.getPrototypeOf(sample) : null;
  const setPerClientData = overviews?.SetPerClientData;

  if (overviews && setPerClientData) {
    overviews.SetPerClientData = function (this: SteamAppOverview, ...args: unknown[]) {
      const result = setPerClientData.apply(this, args);
      const ours = clientDataFor(this.appid);
      if (ours) this.per_client_data = [ours];
      return result;
    };
  }

  return () => {
    if (overviews && setPerClientData) overviews.SetPerClientData = setPerClientData;
  };
}

/**
 * Shows the shortcuts of games not installed here as Steam shows an app it has not installed - its own Install
 * button - by setting the client data Steam's game page reads (steam-deck.md, "Steam draws the install state").
 */
export function showInstallState(): void {
  for (const appId of notInstalled) {
    const overview = appStore.GetAppOverviewByAppID(appId);
    const data = clientDataFor(appId);
    if (!overview || !data) continue;
    written.add(appId);
    if (!overview.installed && overview.display_status === data.display_status && overview.status_percentage === data.status_percentage) continue;

    // The one field Steam keeps; installed, display_status and the per-client views are read from it.
    overview.per_client_data = [data];
  }

  // A game installed since: Steam writes its own state for a shortcut only on changes of its own, so what the plugin
  // wrote would stay. Steam's state for a shortcut - installed and ready - is written back.
  for (const appId of written) {
    if (notInstalled.has(appId)) continue;
    written.delete(appId);
    const overview = appStore.GetAppOverviewByAppID(appId);
    if (overview) overview.per_client_data = [{ ...READY, clientid: "0", client_name: "" }];
  }
}

/** The shortcuts whose state the plugin has written, so it can give them back to Steam's once installed. */
const written = new Set<number>();

/** Steam's own client data for a shortcut: installed, ready to play. */
const READY = { display_status: 11, status_percentage: 100, installed: true, is_available_on_current_platform: true };
