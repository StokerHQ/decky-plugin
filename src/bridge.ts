import { addEventListener, callable, removeEventListener } from "@decky/api";

/** A bridge answer as the launcher sends it: the call's result, or why it failed. */
interface Answer<T> {
  ok: boolean;
  result?: T;
  error?: string;
}

const relay = callable<[method: string, params: object], Answer<unknown>>("call");
const isConnected = callable<[], boolean>("connected");

/** Calls a bridge method of the headless launcher; throws its error as an Error. */
export async function invoke<T>(method: string, params: object = {}): Promise<T> {
  const answer = await relay(method, params);
  if (!answer.ok) throw new Error(answer.error ?? `${method} failed`);
  return answer.result as T;
}

export const connected = () => isConnected();

/** Listens for the events the launcher pushes (downloads, running, installed…); returns the unsubscribe. */
export function onEvent(listener: (event: string, seq: number, data: unknown) => void): () => void {
  const handle = addEventListener<[event: string, seq: number, data: unknown]>("stoker_event", listener);
  return () => removeEventListener("stoker_event", handle);
}

/** Listens for the backend's connection to the launcher coming and going. */
export function onConnection(listener: (connected: boolean) => void): () => void {
  const handle = addEventListener<[connected: boolean]>("stoker_connection", listener);
  return () => removeEventListener("stoker_connection", handle);
}

export interface WhoAmI {
  server: string | null;
  signedIn: boolean;
  accountId?: number;
  personaName?: string;
}

export interface DownloadItem {
  id: string;
  game: string;
  version?: string;
  tool?: string;
  state: string;
  phase?: string;
  progress?: number;
  error?: string;
}

export interface Snapshot {
  seq: number;
  downloads: { items: DownloadItem[] };
}
