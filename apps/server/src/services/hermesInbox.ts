/**
 * Assets inbox: an external agent drops generated assets into `<inbox>/<project>/` with a sidecar JSON, and this
 * service imports each one into that project and proposes it as a pending edit for review.
 *
 *   <inbox>/<project id or name>/title.mov + title.json   {"kind":"title","intent":"...","start_hint":12.5,"duration":4}
 *
 * The sidecar is the commit signal: write the asset first, the sidecar last. It goes through the engine's public HTTP API
 * (the same one the editor uses), so it needs no knowledge of engine internals. Processed files move to `.done/`,
 * failures to `.failed/` with an `.error.txt` beside them.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import { ScarletClient } from "@scarlet/shared";
import { newId } from "@scarlet/timeline";

export const AssetSidecar = z.object({
  kind: z.enum(["title", "motion", "music", "broll", "sfx"]),
  intent: z.string().min(1).max(2000),
  /** Where on the timeline (seconds) the asset should start. Default 0. */
  start_hint: z.number().finite().min(0).optional(),
  /** Seconds it should run. Default: the asset's own length, 5 s for a still. */
  duration: z.number().finite().positive().optional(),
});
export type AssetSidecar = z.infer<typeof AssetSidecar>;

const AUDIO = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus"]);
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const VIDEO = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v"]);
export const ASSET_EXTENSIONS = new Set([...AUDIO, ...IMAGE, ...VIDEO]);

const TRACK_NAME = { title: "Hermes · Titles", motion: "Hermes · Motion", broll: "Hermes · B-roll", music: "Hermes · Music", sfx: "Hermes · SFX" } as const;

export interface InboxOptions {
  dir: string;
  baseUrl: string;
  token: string;
  /** A file must be this old (ms) before it is read, so a half-written asset is never imported. */
  settleMs?: number;
  log?: (line: string) => void;
}

export interface InboxResult { file: string; project?: string; mediaId?: string; changeId?: string; error?: string }

function mediaKind(ext: string): "audio" | "image" | "video" { return AUDIO.has(ext) ? "audio" : IMAGE.has(ext) ? "image" : "video"; }

export async function scanInbox(opts: InboxOptions): Promise<InboxResult[]> {
  const log = opts.log ?? (() => undefined);
  const results: InboxResult[] = [];
  if (!existsSync(opts.dir)) return results;
  const client = new ScarletClient({ baseUrl: opts.baseUrl, token: opts.token });
  const now = Date.now(), settle = opts.settleMs ?? 2000;
  for (const entry of readdirSync(opts.dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const folder = join(opts.dir, entry.name);
    for (const file of readdirSync(folder)) {
      const ext = extname(file).toLowerCase();
      if (!ASSET_EXTENSIONS.has(ext)) continue;
      const asset = join(folder, file), stem = file.slice(0, -ext.length);
      const sidecar = [join(folder, stem + ".json"), join(folder, file + ".json")].find(existsSync);
      if (!sidecar) continue;
      if (now - Math.max(statSync(asset).mtimeMs, statSync(sidecar).mtimeMs) < settle) continue;
      const result: InboxResult = { file: asset, project: entry.name };
      try {
        Object.assign(result, await importOne(client, entry.name, asset, ext, AssetSidecar.parse(JSON.parse(readFileSync(sidecar, "utf8")))));
        move(folder, ".done", [asset, sidecar]);
        log(`[hermes-inbox] imported ${file} into ${entry.name} change=${result.changeId ?? "-"}`);
      } catch (err) {
        result.error = err instanceof Error ? err.message : String(err);
        const moved = move(folder, ".failed", [asset, sidecar]);
        writeFileSync(join(folder, ".failed", file + ".error.txt"), result.error + "\n");
        void moved;
        log(`[hermes-inbox] failed ${file}: ${result.error}`);
      }
      results.push(result);
    }
  }
  return results;
}

function move(folder: string, sub: string, files: string[]) {
  const dest = join(folder, sub);
  mkdirSync(dest, { recursive: true });
  for (const f of files) {
    const base = f.split("/").pop()!;
    let target = join(dest, base), n = 1;
    while (existsSync(target)) target = join(dest, `${n++}-${base}`);
    renameSync(f, target);
  }
}

async function importOne(client: ScarletClient, projectRef: string, asset: string, ext: string, side: AssetSidecar): Promise<Partial<InboxResult>> {
  const { projects } = await client.projects();
  const want = projectRef.toLowerCase();
  const project = projects.find(p => p.id === projectRef) ?? projects.find(p => p.name.toLowerCase() === want);
  if (!project) throw new Error(`no project named or numbered "${projectRef}"`);
  const kind = mediaKind(ext);
  const { media } = await client.importMedia(project.id, { path: asset, kind, name: asset.split("/").pop() });
  const length = side.duration ?? (media.duration && media.duration > 0 ? media.duration : 5);
  const start = side.start_hint ?? 0;
  const { timeline } = await client.timeline(project.id);
  const trackKind = kind === "audio" ? "audio" : "video";
  const name = TRACK_NAME[side.kind];
  let track = timeline.tracks.find(t => t.name === name && t.kind === trackKind);
  const ops: unknown[] = [];
  const trackId = track?.id ?? newId("trk");
  if (!track) ops.push({ op: "addTrack", track: { id: trackId, kind: trackKind, name, muted: false, hidden: false, clips: [] } });
  const clipLength = kind === "image" || !media.duration ? length : Math.min(length, media.duration);
  ops.push({
    op: "addClip", trackId,
    clip: { id: newId("clp"), kind: "media", mediaId: media.id, timelineIn: start, sourceIn: 0, sourceOut: clipLength, speed: 1, opacity: 1, volume: 1,
      audioFadeIn: 0, audioFadeOut: 0, videoFadeIn: 0, videoFadeOut: 0, effects: [], enabled: true, label: `${side.kind}: ${asset.split("/").pop()}` },
  });
  const pending = await client.proposeChangeSummary(project.id, {
    description: `Add ${side.kind} from Hermes: ${side.intent}`.slice(0, 300),
    reason: side.intent,
    intent: "suggestion",
    ops,
    author: { type: "agent", name: "Hermes" },
  } as never);
  return { project: project.id, mediaId: media.id, changeId: pending.change.id };
}

/** Polls the inbox until `stop` is called. */
export function startInbox(opts: InboxOptions, everyMs = 3000): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    scanInbox(opts).catch(err => opts.log?.(`[hermes-inbox] scan failed: ${err instanceof Error ? err.message : err}`)).finally(() => { busy = false; });
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
