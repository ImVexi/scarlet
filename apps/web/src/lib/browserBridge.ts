/**
 * Browser bridge (Hermes fork). The React workspace normally runs inside the Tauri window and talks to the Rust side
 * through `__TAURI_INTERNALS__.invoke`. This file lets the same workspace run in an ordinary browser against a headless
 * engine:
 *
 *   - `window.__SCARLET_BROWSER__ = { url, token }` is injected by the gateway that serves the built UI.
 *   - `invoke()` answers the handful of desktop commands the editor needs from a shell, and refuses the rest (each
 *     caller already shows a failed native command as nothing happening).
 *   - fetch and WebSocket to the fake loopback engine address are rewritten to this origin's `/engine` path, because
 *     the shared client only accepts a token over HTTPS or a loopback address.
 *
 * Native-only features (file pickers, drag-and-drop from the OS, updater, logs, sign-in) stay unavailable.
 */
export interface BrowserSession { url: string; token: string }

/** The engine address the workspace believes it is talking to: loopback, so the shared client accepts the token. */
export const BROWSER_ENGINE_URL = "http://127.0.0.1:8732";

export function browserSession(): BrowserSession | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { __SCARLET_BROWSER__?: BrowserSession }).__SCARLET_BROWSER__;
}

export function isBrowserMode(): boolean {
  return !!browserSession();
}

/** Rewrite the fake engine origin to this origin's proxy path. Everything else passes through. */
function rewrite(address: string): string {
  if (!address.startsWith(BROWSER_ENGINE_URL)) return address;
  const here = `${window.location.origin}/engine`;
  return here + address.slice(BROWSER_ENGINE_URL.length);
}

let installed = false;

/** Patch fetch and WebSocket once, before the workspace makes its first request. */
export function installBrowserTransport() {
  if (installed || !isBrowserMode()) return;
  installed = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === "string") return originalFetch(rewrite(input), init);
    if (input instanceof URL) return originalFetch(rewrite(input.toString()), init);
    if (input instanceof Request && input.url.startsWith(BROWSER_ENGINE_URL)) {
      return originalFetch(new Request(rewrite(input.url), input), init);
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  const Native = window.WebSocket;
  class RewrittenWebSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = typeof url === "string" ? rewrite(url) : rewrite(url.toString());
      const ws = target.replace(/^http/, "ws");
      super(ws, protocols as string | string[] | undefined);
    }
  }
  window.WebSocket = RewrittenWebSocket as unknown as typeof WebSocket;
}

type Handler = (payload: unknown) => void;
const listeners = new Map<string, Set<Handler>>();
function emit(event: string, payload: unknown) { for (const h of listeners.get(event) ?? []) h(payload); }

function subscribe(event: string, cb: Handler) {
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  set.add(cb);
  queueMicrotask(() => {
    if (event === "engine://status") cb(engineStatus());
    if (event === "host://status") cb(hostStatus());
  });
  return () => { set!.delete(cb); };
}

/** Where the browser session saves exports: the gateway serves the engine under /engine. */
const enginePath = (path: string, query = "") => `/engine${path}${query}`;

const engineStatus = () => ({
  url: BROWSER_ENGINE_URL,
  token: browserSession()?.token,
  userId: "usr_local",
  state: "ready" as const,
  error: null,
  dataDir: "/data",
  workDir: "/data",
  logDir: "/data/logs",
  engine: "scarlet-engine",
  engineKind: "headless",
  engineVersion: null,
  pid: null,
  restarts: 0,
  version: "0.1.4",
});

const hostStatus = () => ({
  hostId: null, agents: [], running: [], connected: false, serverUrl: null, name: null, error: null,
  mcpCommand: null, configured: false,
});

const providerSettings = () => ({
  ollama: { url: null, disabled: true }, lmstudio: { url: null, disabled: true },
  openrouter: { hasKey: false, keyFromEnv: false, disabled: true },
  custom: { url: null, urlFromEnv: false, hasKey: false, keyFromEnv: false, disabled: true },
});

/** Answer a desktop command the way the Rust shell would, or say it isn't available here. */
export async function browserInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  switch (cmd) {
    case "engine_status": return engineStatus() as T;
    case "host_status": return hostStatus() as T;
    case "provider_settings": return providerSettings() as T;
    case "desktop_info": return {
      version: "0.1.4", platform: "linux", arch: "x64", configFile: "/data/browser", dataDir: "/data",
      workDir: "/data", logDir: "/data/logs", updates: null,
    } as T;
    case "ffmpeg_status": return { installed: true, canInstall: false, installDir: "", ffmpegPath: "/usr/bin/ffmpeg", ffprobePath: "/usr/bin/ffprobe" } as T;
    case "update_status": return { ready: null, building: null, source: null } as T;
    case "requests_at_once": return { value: 1, default: 1, max: 1 } as T;
    case "open_url": window.open(String(args?.url ?? ""), "_blank", "noopener"); return undefined as T;
    // A browser has no native Save dialog: the file is named here and the engine writes it to the exports folder.
    case "choose_video_export": return { ticket: 0, path: String(args?.fileName ?? "Scarlet.mp4") } as T;
    case "discard_video_export":
    case "keep_video_export":
      return undefined as T;
    case "finish_video_export": {
      const name = String(args?.fileName ?? "") || "Scarlet.mp4";
      return postJson(enginePath("/hermes/exports/video"), { url: String(args?.url ?? ""), name }).then(body => (body as { path: string }).path) as Promise<T>;
    }
    case "finish_folder_export": {
      const files = (args?.files ?? []) as unknown[];
      const folder = String((args as { folder?: string } | undefined)?.folder ?? browserExportFolder() ?? "Scarlet Export");
      return postJson(enginePath("/hermes/exports/handoff"), { folder, files }).then(body => (body as { path: string }).path) as Promise<T>;
    }
    case "desktop_log": return undefined as T;
    case "check_for_release":
    case "latest_update_revision":
    case "agent_login_status":
    case "export_logs":
      return null as T;
    case "message": return undefined as T;
    default:
      throw new Error(`${cmd} isn't available in a browser`);
  }
}

/** The folder name an export asked for, remembered between the hand-off call and the save. */
let exportFolder: string | undefined;
/** The hand-off folder's name, set when the export asks the engine for its file list. */
export function setExportFolderName(path: string) { exportFolder = path.split(/[\\/]/).filter(Boolean).pop(); }
function browserExportFolder() { return exportFolder; }

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Export failed (${response.status})`);
  return response.json();
}

/** Register one of the shell's event streams. */
export function browserListen(event: string, cb: Handler): () => void {
  return subscribe(event, cb);
}
