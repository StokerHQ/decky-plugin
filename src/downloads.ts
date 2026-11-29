import { invoke } from "./bridge";
import { DownloadState, stokerDownloads, stokerQueue } from "./shortcuts";

/** Steam's id for this Deck's own downloads, as against a remote client's. */
const CLIENT = "0";

type SteamDownloadStore = {
  m_DownloadItems: Map<string, SteamDownloadItem[]>;
  m_DownloadOverview: Map<string, Record<string, unknown>>;
  m_DownloadHistory: Map<string, unknown[]>;
  m_fnCallbackDownloadItemsChanged?: { Dispatch(changed: boolean): void };
};

type SteamDownloadItem = { appid: number } & Record<string, unknown>;

const store = () => downloadsStore as unknown as SteamDownloadStore;

/** An idle update's seven progress stages, as Steam's items carry them. */
function idleStages() {
  return Array.from({ length: 7 }, () => ({ bytes_in_progress: 0, bytes_total: 0, estimated_time_remaining_sec: -1 }));
}

/**
 * A download's seven progress stages in the shape Steam's own running downloads have them (measured on a Deck): 1 is
 * the space allocated, done at once; 2 the download; 3 writing to disk; 6 the verification still to come.
 */
function stages(item: DownloadState) {
  const total = item.totalBytes ?? 0;
  const remaining = remainingOf(item);
  const none = { bytes_in_progress: 0, bytes_total: 0, estimated_time_remaining_sec: 0 };

  return [
    none,
    { bytes_in_progress: total, bytes_total: total, estimated_time_remaining_sec: 0 },
    { bytes_in_progress: item.bytes ?? 0, bytes_total: total, estimated_time_remaining_sec: remaining },
    { bytes_in_progress: item.written ?? item.bytes ?? 0, bytes_total: total, estimated_time_remaining_sec: remaining },
    none,
    none,
    { bytes_in_progress: 0, bytes_total: total, estimated_time_remaining_sec: 1 },
  ];
}

const remainingOf = (item: DownloadState) => (item.remainingSeconds === undefined ? -1 : Math.round(item.remainingSeconds));
const percentOf = (item: DownloadState) =>
  Math.round(100 * (item.totalBytes ? (item.bytes ?? 0) / item.totalBytes : item.total ? (item.done ?? 0) / item.total : 0));
const finished = (item: DownloadState) => item.state.startsWith("Completed");

/** One of Stoker's downloads as an item of Steam's download list. */
function steamItem(appId: number, item: DownloadState, position: number): SteamDownloadItem {
  const done = finished(item);
  const percent = done ? 100 : percentOf(item);
  const idle = () => ({ has_update: false, completed: false, progress: idleStages(), overall_percent_complete: 0, overall_estimated_time_remaining_sec: -1 });

  return {
    appid: appId,
    active: item.state === "Running",
    paused: item.state === "Paused",
    completed: done,
    deferred_time: 0,
    queue_index: done ? -1 : position,
    update_result: 0,
    update_error: item.error ?? "",
    completed_time: done && item.finishedAt ? Math.floor(Date.parse(item.finishedAt) / 1000) : 0,
    buildid: 0,
    target_buildid: 0,
    launch_on_completion: false,
    update_type_info: [
      {
        has_update: true,
        completed: done,
        progress: done ? idleStages() : stages(item),
        overall_percent_complete: percent,
        overall_estimated_time_remaining_sec: done ? -1 : remainingOf(item),
      },
      idle(),
      idle(),
    ],
    overall_percent_complete: percent,
  };
}

/** When each of Stoker's downloads was first seen running, as Steam's `update_start_time` (seconds). */
const startedAt = new Map<string, number>();

/** How many speed samples Steam's history holds, oldest first: what its Downloads page draws its graph from. */
const HISTORY = 130;

/** One second's speed, in the shape of Steam's history samples. */
interface Sample {
  appid: number;
  rt_sample_time: number;
  disc_bytes_per_second: number;
  network_bytes_per_second: number;
  is_upload: boolean;
}

const emptySample = (): Sample => ({ appid: 0, rt_sample_time: 0, disc_bytes_per_second: 0, network_bytes_per_second: 0, is_upload: false });

/** Stoker's own speed history, one sample a second while a Stoker download runs. */
const history: Sample[] = Array.from({ length: HISTORY }, emptySample);

function sample(appId: number, item: DownloadState): void {
  const now = Math.floor(Date.now() / 1000);
  if (history[HISTORY - 1].rt_sample_time === now) history.pop();
  else history.shift();
  history.push({
    appid: appId,
    rt_sample_time: now,
    disc_bytes_per_second: item.diskBytesPerSecond ?? 0,
    network_bytes_per_second: item.bytesPerSecond ?? 0,
    is_upload: false,
  });
}


/** Stoker's items as they go into Steam's list, and their apps. */
let mine: SteamDownloadItem[] = [];
let ours = new Set<number>();

/** The overview shown in place of Steam's while a Stoker download runs and Steam's does not; undefined otherwise. */
let ourOverview: Record<string, unknown> | undefined;

/** What Steam last wrote as its overview and history, put back whenever Stoker's is not shown. */
let steamOverview: Record<string, unknown> | undefined;
let steamHistory: unknown[] | undefined;

/** Set while the plugin writes Steam's history itself, so the write is not taken for Steam's. */
let writingHistory = false;

/**
 * Brings Stoker's part of Steam's download store up to date - its items in the list, its download in the overview
 * while it runs and Steam's own does not - and writes it. Every write to those, Steam's included, goes through the
 * plugin's merge (`patchDownloads`), so whatever Steam rewrites, Stoker's part is in it.
 */
export function refreshSteamDownloads(): void {
  // Steam's list has one item per app: a game's download still waiting or running before a finished one, and of
  // finished ones the first Stoker lists.
  const queue = stokerQueue()
    .filter(({ item }) => item.state !== "Failed" && item.state !== "Cancelled")
    .filter((entry, _i, all) => {
      const same = all.filter((other) => other.appId === entry.appId);
      const open = same.find((other) => !finished(other.item));
      return (open ?? same[0]) === entry;
    });

  let position = 0;
  const previous = ours;
  mine = queue.map(({ appId, item }) => steamItem(appId, item, finished(item) ? -1 : position++));
  ours = new Set(mine.map((i) => i.appid));

  const items = store().m_DownloadItems;
  items.set(CLIENT, (items.get(CLIENT) ?? []).filter((i) => !previous.has(i.appid)));

  // What Steam's own update of the list ends with: the Downloads page keeps its sections as it last built them, and
  // builds them again only on this.
  store().m_fnCallbackDownloadItemsChanged?.Dispatch(true);

  const running = queue.find(({ item }) => item.state === "Running");
  ourOverview = running && !((steamOverview?.update_appid as number) > 0) ? overviewFor(running.appId, running.item) : undefined;
  showOverview();
}

/** Writes the overview and history to show now: Stoker's while it is shown, else Steam's own. */
function showOverview(): void {
  const overview = ourOverview ?? steamOverview;
  if (overview) store().m_DownloadOverview.set(CLIENT, overview);
  const samples = ourOverview ? [...history] : steamHistory;
  if (!samples) return;
  writingHistory = true;
  try {
    store().m_DownloadHistory.set(CLIENT, samples);
  } finally {
    writingHistory = false;
  }
}

/**
 * Steam's overview of a running download, field for field as Steam's own (measured on a Deck): "Updating" with
 * flags 97 is what Steam sets while it downloads, a first install as much as an update. A paused or waiting Stoker
 * download gets none: Steam's header then shows the head of the queue as it shows a paused download of its own.
 */
function overviewFor(appId: number, item: DownloadState): Record<string, unknown> {
  sample(appId, item);
  if (!startedAt.has(item.id)) startedAt.set(item.id, Math.floor(Date.now() / 1000));
  const speed = item.bytesPerSecond ?? 0;
  const steams = steamOverview ?? {};

  return {
    ...steams,
    remote_client_id: CLIENT,
    update_state: "Updating",
    update_state_flags: 97,
    update_appid: appId,
    update_is_upload: false,
    update_is_install: true,
    update_network_bytes_per_second: speed,
    update_peak_network_bytes_per_second: Math.max(speed, (steams.update_peak_network_bytes_per_second as number) ?? 0),
    update_disc_bytes_per_second: item.diskBytesPerSecond ?? 0,
    progress: stages(item),
    overall_percent_complete: percentOf(item),
    overall_estimated_time_remaining_sec: remainingOf(item),
    update_start_time: startedAt.get(item.id),
    paused: false,
  };
}
/** The Stoker download item of a shortcut that is waiting, running or paused, if there is one. */
function stokerItemOf(appId: number): DownloadState | undefined {
  return stokerQueue().find((e) => e.appId === appId && !finished(e.item) && e.item.state !== "Failed" && e.item.state !== "Cancelled")?.item;
}

function finishedItemOf(appId: number): DownloadState | undefined {
  return stokerQueue().find((e) => e.appId === appId && finished(e.item))?.item;
}

const call = (method: string, params: object) => void invoke(method, params).catch(() => undefined);

/**
 * Hooks Steam into Stoker's queue: Steam rewrites its download list and overview from its own client, and Stoker's
 * items go back in each time; and Steam's own download controls - a game's Pause and Resume, the Downloads page's
 * order and removal, pausing every download - act on Stoker's downloads for Stoker's games and on Steam's for the rest.
 * Returns what puts Steam's back.
 */
export function patchDownloads(): () => void {
  // Every write to Steam's download list, overview and history - Steam's own, by whichever of its paths, and the
  // plugin's - goes through these, so Stoker's part is always in what Steam holds. Steam's own overview and history
  // are kept as Steam last wrote them, to show again whenever Stoker's is not.
  const items = store().m_DownloadItems;
  const overviews = store().m_DownloadOverview;
  const histories = store().m_DownloadHistory;
  const setItems = items.set;
  const setOverview = overviews.set;
  const setHistory = histories.set;
  steamOverview = overviews.get(CLIENT);
  steamHistory = histories.get(CLIENT);

  items.set = function (key: string, value: SteamDownloadItem[]) {
    if (key === CLIENT && Array.isArray(value)) value = [...value.filter((i) => !ours.has(i.appid)), ...mine];
    return setItems.call(this, key, value);
  };
  overviews.set = function (key: string, value: Record<string, unknown>) {
    if (key === CLIENT && value !== ourOverview && value !== steamOverview) {
      steamOverview = value;
      if ((value.update_appid as number) > 0 && !ours.has(value.update_appid as number)) ourOverview = undefined;
      if (ourOverview) value = ourOverview;
    }
    return setOverview.call(this, key, value);
  };
  histories.set = function (key: string, value: unknown[]) {
    if (key === CLIENT && !writingHistory) {
      steamHistory = value;
      if (ourOverview) value = [...history];
    }
    return setHistory.call(this, key, value);
  };
  const downloads = SteamClient.Downloads;
  const original = { ...downloads };

  /** A per-app control: Stoker's for a Stoker game, Steam's otherwise. */
  const route = (name: keyof typeof downloads, stoker: (appId: number) => boolean) => {
    const steam = original[name] as (...args: unknown[]) => unknown;
    // Answered as Steam's own calls answer, with a promise: Steam's interface waits on it.
    (downloads as Record<string, unknown>)[name] = function (appId: number, ...rest: unknown[]) {
      return stoker(appId) ? Promise.resolve() : steam.call(downloads, appId, ...rest);
    };
  };

  route("PauseAppUpdate", (appId) => {
    const item = stokerItemOf(appId);
    if (item) call("pauseDownload", { id: item.id });
    return !!item;
  });
  route("ResumeAppUpdate", (appId) => {
    const item = stokerItemOf(appId);
    if (item) call("resumeDownload", { id: item.id });
    return !!item;
  });
  route("QueueAppUpdate", (appId) => {
    const item = stokerItemOf(appId);
    if (item) call("resumeDownload", { id: item.id });
    return !!item;
  });
  route("MoveAppUpdateUp", (appId) => {
    const item = stokerItemOf(appId);
    if (item) call("moveDownload", { id: item.id, delta: -1 });
    return !!item;
  });
  route("MoveAppUpdateDown", (appId) => {
    const item = stokerItemOf(appId);
    if (item) call("moveDownload", { id: item.id, delta: 1 });
    return !!item;
  });
  route("RemoveFromDownloadList", (appId) => {
    const waiting = stokerItemOf(appId);
    if (waiting) call("cancelDownload", { id: waiting.id });
    else if (finishedItemOf(appId)) call("clearFinishedDownloads", {});
    return !!waiting || !!finishedItemOf(appId);
  });

  // Steam's Pause and Resume of every download pause and resume Stoker's with Steam's own.
  downloads.EnableAllDownloads = function (enable: boolean, ...rest: unknown[]) {
    const items = enable ? stokerDownloads("Paused") : stokerDownloads("Running", "Queued");
    for (const item of items) call(enable ? "resumeDownload" : "pauseDownload", { id: item.id });
    return original.EnableAllDownloads.call(downloads, enable, ...rest);
  };

  refreshSteamDownloads();

  return () => {
    Object.assign(downloads, original);
    items.set = setItems;
    overviews.set = setOverview;
    histories.set = setHistory;
    items.set(CLIENT, (items.get(CLIENT) ?? []).filter((i) => !ours.has(i.appid)));
    if (steamOverview) overviews.set(CLIENT, steamOverview);
    if (steamHistory) histories.set(CLIENT, steamHistory);
    mine = [];
    ours = new Set();
    ourOverview = undefined;
  };
}