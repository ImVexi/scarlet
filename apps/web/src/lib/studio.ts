import { create } from "zustand";

/**
 * The studio service (encode on Will's box, files and drives). The gateway serves it on this same origin under
 * /studio/api, behind the same login, so a plain relative fetch is all it takes.
 */
const BASE = "/studio/api";

export type Encoder = "h264" | "hevc" | "prores";
export const ENCODERS: { value: Encoder; label: string; hint: string }[] = [
  { value: "h264", label: "H.264", hint: "crf 20 · plays everywhere" },
  { value: "hevc", label: "HEVC", hint: "crf 22 · smaller files" },
  { value: "prores", label: "ProRes", hint: "large, for finishing" },
];

export interface EncodeJob {
  jobId: string; dir: string; state: string; progress: number; queue?: number | null;
  encoder?: string; crf?: number | null; preset?: string | null; width?: number | null; height?: number | null;
  input?: string | null; source?: string | null; note?: string | null; updated?: number; created?: number | string | null;
  output?: string | null; outputSize?: number | null; error?: string | null; log?: string | null;
  projectId?: string; project?: string | null;
}

export async function studioGet<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path, { cache: "no-store" });
  if (!r.ok) throw new Error(r.status === 401 ? "Signed out. Reload the page to sign in again." : `Studio answered ${r.status}`);
  return r.json() as Promise<T>;
}

export async function studioPost<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({})) as T & { error?: string };
  if (!r.ok || (out as { error?: string }).error) throw new Error((out as { error?: string }).error || `Studio answered ${r.status}`);
  return out;
}

export const isDone = (j: Pick<EncodeJob, "state">) => /^(done|complete|completed)$/.test(j.state);
export const isFailed = (j: Pick<EncodeJob, "state">) => /fail|error/.test(j.state);
export const isActive = (j: Pick<EncodeJob, "state">) => !isDone(j) && !isFailed(j);

export function outputPath(j: EncodeJob): string | undefined {
  return j.output ? `/srv/render/Exports/${j.dir}/${j.output}` : undefined;
}
export const downloadUrl = (j: EncodeJob) => `${BASE}/encode/file?job=${encodeURIComponent(j.dir)}`;

interface StudioState {
  jobs: EncodeJob[]; available: boolean; loaded: boolean; error: string;
  load: () => Promise<void>;
}

export const useStudio = create<StudioState>((set) => ({
  jobs: [], available: false, loaded: false, error: "",
  async load() {
    try {
      const r = await studioGet<{ jobs: EncodeJob[]; available: boolean }>("/encode/jobs");
      set({ jobs: r.jobs ?? [], available: !!r.available, loaded: true, error: "" });
    } catch (e) {
      set({ loaded: true, error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/** Keeps the encode list fresh while something shows it: quickly when a job is moving, slowly otherwise. */
export function watchEncodes(): () => void {
  watchers++;
  void useStudio.getState().load();
  if (!timer) {
    let n = 0;
    timer = setInterval(() => {
      if (document.hidden) return;
      n++;
      const busy = useStudio.getState().jobs.some(isActive);
      if (busy || n % 5 === 0) void useStudio.getState().load();
    }, 3000);
  }
  return () => {
    if (--watchers === 0 && timer) { clearInterval(timer); timer = undefined; }
  };
}

export function useLatestEncode(projectId: string): EncodeJob | undefined {
  return useStudio(s => s.jobs.find(j => j.projectId === projectId));
}
