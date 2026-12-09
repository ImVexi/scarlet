import { afterEach, describe, expect, it, vi } from "vitest";
import { sendToSsd, type SsdState } from "./studio";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("sendToSsd", () => {
  it("starts the copy, reports progress, then the share path", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/ssd/send")) return json({ job: "abc" });
      return calls.filter(c => c.includes("/job?")).length < 2
        ? json({ state: "running", percent: 40, copied: 4, total: 10 })
        : json({ state: "done", name: "x", share: "\\\\10.0.0.228\\render\\SSD\\x", total: 10, copied: 10 });
    }));
    const seen: SsdState[] = [];
    const p = sendToSsd("pack", "ipad-bench", s => seen.push(s));
    await vi.runAllTimersAsync();
    await p;
    expect(seen[0]!.phase).toBe("running");
    expect(seen.some(s => s.phase === "running" && s.percent === 40)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ phase: "done", share: "\\\\10.0.0.228\\render\\SSD\\x" });
  });

  it("surfaces the server's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "Not enough free space" }, 400)));
    const seen: SsdState[] = [];
    await sendToSsd("project", "prj_x", s => seen.push(s));
    expect(seen.at(-1)).toMatchObject({ phase: "error", error: "Not enough free space" });
  });
});
