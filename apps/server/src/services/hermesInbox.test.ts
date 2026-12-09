import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createProject, type Project } from "@scarlet/timeline";
import { createApp, type ScarletApp } from "../app.js";
import { accessToken } from "../auth.js";
import { scanInbox } from "./hermesInbox.js";

let directory: string, inbox: string, workspace: ScarletApp, project: Project, base: string;
let server: ReturnType<typeof serve>;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "scarlet-inbox-test-"));
  inbox = join(directory, "inbox");
  mkdirSync(inbox, { recursive: true });
  workspace = createApp({ dataDir: join(directory, "data"), skillsSeedDir: join(directory, "empty-seed"), env: {}, log: () => undefined });
  project = workspace.ctx.repos.projects.insert(createProject("Inbox test"));
  await new Promise<void>(resolve => {
    server = serve({ fetch: workspace.app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => {
      base = `http://127.0.0.1:${info.port}`;
      resolve();
    });
  });
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await workspace.ctx.close();
  rmSync(directory, { recursive: true, force: true });
});

function tone(path: string) {
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", path]);
}

it("imports a sidecar'd asset into its project and proposes it for review", async () => {
  const folder = join(inbox, project.id);
  mkdirSync(folder, { recursive: true });
  const asset = join(folder, "bed.wav");
  tone(asset);
  writeFileSync(join(folder, "bed.json"), JSON.stringify({ kind: "music", intent: "A quiet bed under the opening", start_hint: 2, duration: 1 }));

  const results = await scanInbox({ dir: inbox, baseUrl: base, token: accessToken(workspace.ctx), settleMs: 0 });

  expect(results).toHaveLength(1);
  expect(results[0]!.error).toBeUndefined();
  expect(results[0]!.project).toBe(project.id);
  expect(results[0]!.mediaId).toBeTruthy();
  expect(results[0]!.changeId).toBeTruthy();
  // The asset is in the project, on a track of its own, at the time the sidecar asked for.
  const { media } = await (await fetch(`${base}/api/projects/${project.id}/media`, { headers: { authorization: `Bearer ${accessToken(workspace.ctx)}` } })).json() as { media: { kind: string }[] };
  expect(media.some(m => m.kind === "audio")).toBe(true);
  const pending = workspace.ctx.repos.changes.get(results[0]!.changeId!)!;
  expect(pending.state).toBe("proposed");
  expect(pending.description).toContain("A quiet bed under the opening");
  // It moved aside so the same file is never imported twice.
  expect(readdirSync(join(folder, ".done")).sort()).toEqual(["bed.json", "bed.wav"]);
});

it("reports an unknown project and moves nothing out of the way", async () => {
  const folder = join(inbox, "NoSuchProject");
  mkdirSync(folder, { recursive: true });
  const asset = join(folder, "x.wav");
  tone(asset);
  writeFileSync(join(folder, "x.json"), JSON.stringify({ kind: "sfx", intent: "A click" }));
  const results = await scanInbox({ dir: inbox, baseUrl: base, token: accessToken(workspace.ctx), settleMs: 0 });
  expect(results[0]!.error).toContain("no project");
  expect(readdirSync(join(folder, ".failed")).some(f => f.endsWith(".error.txt"))).toBe(true);
  expect(readFileSync(join(folder, ".failed", "x.wav.error.txt"), "utf8")).toContain("no project");
});

it("leaves a file alone until its size has settled", async () => {
  const folder = join(inbox, project.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "late.json"), JSON.stringify({ kind: "sfx", intent: "A click" }));
  writeFileSync(join(folder, "late.wav"), "not yet");
  const results = await scanInbox({ dir: inbox, baseUrl: base, token: accessToken(workspace.ctx), settleMs: 60_000 });
  expect(results).toHaveLength(0);
});
