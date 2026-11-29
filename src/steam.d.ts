/** The parts of Steam's own client API in its CEF context that this plugin uses. Steam ships no types for them. */

/** An app's overview. `per_client_data` is the field Steam keeps; the rest are computed from it and cannot be set. */
interface SteamAppOverview {
  appid: number;
  display_name: string;
  m_gameid: string;
  readonly installed: boolean;
  readonly display_status: number;
  readonly status_percentage: number;
  per_client_data: SteamPerClientData[];
}

interface SteamPerClientData {
  clientid: string;
  client_name: string;
  display_status: number;
  status_percentage: number;
  installed: boolean;
  is_available_on_current_platform: boolean;
}

declare const SteamClient: {
  Installs: {
    OpenInstallWizard(appIds: number[], ...rest: unknown[]): unknown;
  };
  Downloads: {
    EnableAllDownloads(enable: boolean, ...rest: unknown[]): unknown;
    PauseAppUpdate(appId: number, ...rest: unknown[]): unknown;
    ResumeAppUpdate(appId: number, ...rest: unknown[]): unknown;
    QueueAppUpdate(appId: number, ...rest: unknown[]): unknown;
    MoveAppUpdateUp(appId: number, ...rest: unknown[]): unknown;
    MoveAppUpdateDown(appId: number, ...rest: unknown[]): unknown;
    RemoveFromDownloadList(appId: number, ...rest: unknown[]): unknown;
    RegisterForDownloadItems(callback: (...args: unknown[]) => void): { unregister(): void };
    RegisterForDownloadOverview(callback: (...args: unknown[]) => void): { unregister(): void };
  };
  Apps: {
    AddShortcut(name: string, exe: string, startDir: string, launchOptions: string): Promise<number>;
    RemoveShortcut(appId: number): void;
    SetShortcutName(appId: number, name: string): void;
    SetShortcutExe(appId: number, exe: string): void;
    SetShortcutStartDir(appId: number, dir: string): void;
    SetShortcutLaunchOptions(appId: number, options: string): void;
    SetShortcutIcon(appId: number, path: string): void;
    SpecifyCompatTool(appId: number, tool: string): void;
    SetCustomArtworkForApp(appId: number, base64: string, extension: string, assetType: number): Promise<unknown>;
  };
};

interface SteamCollection {
  id: string;
  displayName: string;
  allApps: SteamAppOverview[];
  visibleApps: SteamAppOverview[];
  AsDragDropCollection(): { AddApps(apps: SteamAppOverview[]): void; RemoveApps(apps: SteamAppOverview[]): void };
  Save(): Promise<void>;
}

declare const collectionStore: {
  GetUserCollectionsByName(name: string): SteamCollection[];
  NewUnsavedCollection(name: string, filter: undefined, apps: SteamAppOverview[]): SteamCollection;
};

declare const appStore: {
  GetAppOverviewByAppID(appId: number): SteamAppOverview | null;
  allApps: SteamAppOverview[];
};

/** Steam's store of its downloads; the plugin answers its item lookup for Stoker's (shortcuts.ts). */
declare const downloadsStore: object;
