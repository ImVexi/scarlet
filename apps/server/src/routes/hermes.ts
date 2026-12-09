/**
 * Hermes assets inbox: lets an external agent (Hermes) hand generated assets to this engine.
 *
 *   POST /hermes/inbox/scan   import everything waiting in the inbox now
 *   GET  /hermes/inbox        what is waiting, per project folder
 *
 * The watcher runs in the engine when SCARLET_HERMES_INBOX is set (see cli.ts).
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { accessToken } from "../auth.js";
import type { AppEnv } from "../auth.js";
import type { Ctx } from "../context.js";
import { scanInbox } from "../services/hermesInbox.js";

export function inboxDir(ctx: Ctx) {
  return process.env.SCARLET_HERMES_INBOX || join(ctx.paths.root, "inbox");
}

export function hermesRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const self = (url: string) => process.env.SCARLET_SELF_URL || new URL(url).origin;

  r.get("/hermes/inbox", c => {
    const dir = inboxDir(ctx);
    const folders = existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith("."))
          .map(e => ({ project: e.name, files: readdirSync(join(dir, e.name)).filter(f => !f.endsWith(".json")) }))
      : [];
    return c.json({ dir, folders });
  });

  r.post("/hermes/inbox/scan", async c => {
    const results = await scanInbox({ dir: inboxDir(ctx), baseUrl: self(c.req.url), token: accessToken(ctx), settleMs: 0, log: line => ctx.log(line) });
    return c.json({ results });
  });

  return r;
}
