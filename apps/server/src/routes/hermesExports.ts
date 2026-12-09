/**
 * Browser-mode exports (Hermes fork). The Tauri shell saves with a native dialog; a browser has none, so the finished
 * render (or an NLE hand-off folder) is written here instead, under SCARLET_EXPORTS_DIR (default `<data>/exports`).
 *
 *   POST /hermes/exports/video   { url, name }  stream an engine file URL into the exports folder
 *   POST /hermes/exports/handoff { folder, files }  write a hand-off folder under the exports root
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, normalize, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Hono } from "hono";
import { z } from "zod/v3";
import { accessToken } from "../auth.js";
import type { AppEnv } from "../auth.js";
import type { Ctx } from "../context.js";
import { badRequest } from "../errors.js";
import { jsonBody } from "./util.js";

export function exportsDir(ctx: Ctx) {
  return process.env.SCARLET_EXPORTS_DIR || join(ctx.paths.root, "exports");
}

const safeName = (name: string) => basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 160) || "Scarlet";

/** A path inside `root`, refusing anything that climbs out of it. */
function inside(root: string, path: string) {
  const target = resolve(root, normalize(path).replace(/^([/\\])+/, ""));
  if (target !== root && !target.startsWith(root + sep)) throw badRequest("outside_exports", "A hand-off file named a path outside the folder.");
  return target;
}

export function hermesExportRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();

  r.get("/hermes/exports", c => c.json({ dir: exportsDir(ctx) }));

  r.post("/hermes/exports/video", async c => {
    const body = await jsonBody(c, z.object({ url: z.string().min(1), name: z.string().min(1).max(200) }));
    const dir = exportsDir(ctx);
    mkdirSync(dir, { recursive: true });
    const named = safeName(body.name);
    const stem = named.replace(/\.[a-z0-9]{2,5}$/i, "");
    const ext = named.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? ".mp4";
    let target = join(dir, stem + ext);
    for (let n = 2; existsSync(target); n++) target = join(dir, `${stem} (${n})${ext}`);
    // Ask this engine for its own file, with the workspace token, whatever address the window used.
    const url = new URL(body.url);
    const self = process.env.SCARLET_SELF_URL || `http://127.0.0.1:${url.port || 4000}`;
    const response = await fetch(self + url.pathname + url.search, { headers: { authorization: `Bearer ${accessToken(ctx)}` } });
    if (!response.ok || !response.body) throw badRequest("export_fetch", `The render couldn't be read (${response.status}).`);
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(target));
    const { size } = await stat(target);
    return c.json({ path: target, bytes: size });
  });

  r.post("/hermes/exports/handoff", async c => {
    const body = await jsonBody(c, z.object({
      folder: z.string().min(1).max(400),
      files: z.array(z.union([
        z.object({ path: z.string(), text: z.string() }),
        z.object({ path: z.string(), source: z.string(), size: z.number().optional() }),
      ])).max(5000),
    }));
    const root = exportsDir(ctx);
    mkdirSync(root, { recursive: true });
    const dest = inside(root, safeName(body.folder));
    if (existsSync(dest)) throw badRequest("exists", "Something with that name is already in the exports folder.");
    const staging = join(root, `.${basename(dest)}.scarlet-${process.pid}-${Date.now()}`);
    await mkdir(staging, { recursive: true });
    const library = resolve(ctx.paths.root);
    try {
      for (const file of body.files) {
        const target = inside(staging, file.path);
        await mkdir(dirname(target), { recursive: true });
        if ("text" in file) {
          await writeFile(target, file.text);
          continue;
        }
        // Only Scarlet's own library is copied from, and only the file that was named.
        const source = resolve(file.source);
        if (!(source.startsWith(library + sep))) throw badRequest("outside_library", "The export named a file outside Scarlet's library.");
        await copyFile(source, target);
      }
      renameSync(staging, dest);
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      throw err;
    }
    return c.json({ path: dest });
  });

  return r;
}

/** Where exports land, for a quick check by hand. */
export function exportsInfo(ctx: Ctx) {
  return { dir: exportsDir(ctx), exists: existsSync(exportsDir(ctx)), tokenLength: readFileSync(ctx.paths.accessToken, "utf8").trim().length };
}
