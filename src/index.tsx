import { ButtonItem, Field, PanelSection, PanelSectionRow, TextField, staticClasses } from "@decky/ui";
import { definePlugin } from "@decky/api";
import { useCallback, useEffect, useState } from "react";
import { FaFire } from "react-icons/fa";

import { DownloadItem, Snapshot, WhoAmI, connected, invoke, onConnection, onEvent } from "./bridge";
import { patchContextMenu } from "./contextMenu";
import { patchDownloads, refreshSteamDownloads } from "./downloads";
import { patchInstalls } from "./installs";
import { PhoneSignIn } from "./phoneSignIn";
import { patchLibrary } from "./libraryTab";
import { DownloadState, patchSteamState, removeShortcuts, showInstallState, syncShortcuts, trackDownloads } from "./shortcuts";

/** How often Stoker's install state is put back on the shortcuts, which Steam resets from its own data. */
const INSTALL_STATE_MS = 2000;

/** The last sync's outcome, for the panel. */
let lastSync: string | null = null;

/** Brings the shortcuts in line with the library, once at a time. */
let syncing: Promise<void> | null = null;
function sync(): Promise<void> {
  syncing ??= syncShortcuts()
    .then((r) => { lastSync = `${r.total} games${r.added ? `, ${r.added} added` : ""}${r.removed ? `, ${r.removed} removed` : ""}`; })
    .catch((e: Error) => { lastSync = `Not synced: ${e.message}`; })
    .finally(() => { syncing = null; });
  return syncing;
}

/**
 * Makes Steam's library follow who is signed in to Stoker: their library when someone is, nothing of Stoker's when
 * nobody is. Run when the launcher comes up and after every sign-in and sign-out.
 */
async function followAccount(): Promise<void> {
  if (!(await connected())) return;

  if (!(await invoke<WhoAmI>("whoAmI")).signedIn) {
    await syncing;
    await removeShortcuts();
    lastSync = null;
    return;
  }

  await sync();
  trackDownloads((await invoke<Snapshot>("snapshot")).downloads.items as unknown as DownloadState[]);
  refreshSteamDownloads();
}

/** The quick-access panel: whether Stoker runs here, its server, who is signed in, and what it is downloading. */
function Content() {
  const [running, setRunning] = useState<boolean | null>(null);
  const [me, setMe] = useState<WhoAmI | null>(null);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const up = await connected();
    setRunning(up);
    if (!up) return;
    try {
      setMe(await invoke<WhoAmI>("whoAmI"));
      setDownloads((await invoke<Snapshot>("snapshot")).downloads.items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  /** After a sign-in or a sign-out: the panel, then Steam's library. */
  const accountChanged = useCallback(async () => {
    await refresh();
    await followAccount();
  }, [refresh]);

  useEffect(() => {
    void refresh();
    const stopConnection = onConnection(() => void refresh());
    const stopEvents = onEvent((event, _seq, data) => {
      if (event === "downloads") setDownloads((data as Snapshot["downloads"]).items);
    });
    return () => {
      stopConnection();
      stopEvents();
    };
  }, [refresh]);

  if (running === false) {
    return (
      <PanelSection title="Stoker">
        <PanelSectionRow>
          <Field label="Stoker isn't running on this Deck" description="In Desktop Mode: stoker-launcher service install" />
        </PanelSectionRow>
      </PanelSection>
    );
  }

  if (me === null) return <PanelSection title="Stoker"><PanelSectionRow><Field label="Connecting…" /></PanelSectionRow></PanelSection>;

  return (
    <>
      {error && (
        <PanelSection>
          <PanelSectionRow><Field label="Stoker" description={error} /></PanelSectionRow>
        </PanelSection>
      )}
      {me.server === null ? (
        <ServerForm onDone={refresh} onError={setError} />
      ) : !me.signedIn ? (
        <>
          <PhoneSignIn onSignedIn={accountChanged} />
          <SignInForm server={me.server} onDone={accountChanged} onError={setError} />
        </>
      ) : (
        <>
          <PanelSection title="Stoker">
            <PanelSectionRow><Field label={me.personaName} description={me.server} /></PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" onClick={async () => { await invoke("signOut"); await accountChanged(); }}>Sign out</ButtonItem>
            </PanelSectionRow>
          </PanelSection>
          <LibrarySection />
        </>
      )}
      {downloads.length > 0 && (
        <PanelSection title="Downloads">
          {downloads.map((item) => (
            <PanelSectionRow key={item.id}>
              <Field label={item.game} description={describe(item)} />
            </PanelSectionRow>
          ))}
        </PanelSection>
      )}
    </>
  );
}

/** The library in Steam: how many games have shortcuts, and syncing them again. */
function LibrarySection() {
  const [status, setStatus] = useState(lastSync);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    await sync();
    setStatus(lastSync);
    setBusy(false);
  };

  return (
    <PanelSection title="Library">
      {status && <PanelSectionRow><Field label="In Steam" description={status} /></PanelSectionRow>}
      <PanelSectionRow><ButtonItem layout="below" disabled={busy} onClick={run}>{busy ? "Syncing…" : "Sync library"}</ButtonItem></PanelSectionRow>
    </PanelSection>
  );
}

function describe(item: DownloadItem): string {
  if (item.error) return item.error;
  const percent = typeof item.progress === "number" ? ` ${Math.round(item.progress * 100)}%` : "";
  return `${item.phase ?? item.state}${percent}`;
}

function ServerForm({ onDone, onError }: { onDone: () => void; onError: (error: string | null) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  const connect = async () => {
    setBusy(true);
    try {
      const answer = await invoke<{ ok: boolean; error?: string }>("connectServer", { url });
      onError(answer.ok ? null : answer.error ?? "That server did not answer.");
      if (answer.ok) onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelSection title="Connect to your Stoker server">
      <PanelSectionRow><TextField label="Server address" value={url} onChange={(e) => setUrl(e.target.value)} /></PanelSectionRow>
      <PanelSectionRow><ButtonItem layout="below" disabled={busy || url.trim() === ""} onClick={connect}>Connect</ButtonItem></PanelSectionRow>
    </PanelSection>
  );
}

function SignInForm({ server, onDone, onError }: { server: string; onDone: () => void; onError: (error: string | null) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const signIn = async () => {
    setBusy(true);
    try {
      const answer = await invoke<{ ok: boolean; error?: string }>("signInWithPassword", { username, password });
      setPassword("");
      onError(answer.ok ? null : answer.error ?? "Signing in failed.");
      if (answer.ok) onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelSection title="Or with your password">
      <PanelSectionRow><Field label={server} /></PanelSectionRow>
      <PanelSectionRow><TextField label="Username" value={username} onChange={(e) => setUsername(e.target.value)} /></PanelSectionRow>
      <PanelSectionRow><TextField label="Password" bIsPassword value={password} onChange={(e) => setPassword(e.target.value)} /></PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={busy || username === "" || password === ""} onClick={signIn}>Sign in</ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}

export default definePlugin(() => {
  // The library in Steam follows Stoker's: once the launcher is there, and again whenever what is installed changes.
  void followAccount();
  const stopConnection = onConnection((up) => { if (up) void followAccount(); });
  const stopEvents = onEvent((event, _seq, data) => {
    if (event === "installed") void followAccount();
    if (event === "downloads") {
      trackDownloads((data as { items: DownloadState[] }).items);
      refreshSteamDownloads();
    }
  });
  const installState = setInterval(showInstallState, INSTALL_STATE_MS);
  const unpatchLibrary = patchLibrary();
  const unpatchInstalls = patchInstalls();
  const unpatchSteamState = patchSteamState();
  const unpatchContextMenu = patchContextMenu();
  const unpatchDownloads = patchDownloads();

  return {
    name: "Stoker",
    titleView: <div className={staticClasses.Title}>Stoker</div>,
    content: <Content />,
    icon: <FaFire />,
    onDismount() {
      stopConnection();
      stopEvents();
      clearInterval(installState);
      unpatchLibrary();
      unpatchInstalls();
      unpatchSteamState();
      unpatchContextMenu();
      unpatchDownloads();
    },
  };
});
