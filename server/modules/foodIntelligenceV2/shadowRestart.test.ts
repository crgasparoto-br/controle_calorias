import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const fixture = fileURLToPath(new URL("./shadowRestart.fixture.ts", import.meta.url));

type Marker = { event: string; bootId: string; pid: number; detail?: unknown };

function runFixture(flag: "true" | "false", bootId: "old" | "new") {
  return new Promise<{ marks: Marker[]; code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fixture, bootId], {
      env: { NODE_ENV: "production", FOOD_V2_SHADOW_ENABLED: flag },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const marks: Marker[] = [];
    let diagnostic = "";
    let failure: Error | undefined;
    let signalled = false;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(new Error(`Timed out: ${bootId} process`)), 6000);
    child.once("error", error => { failure ??= error; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      diagnostic = (diagnostic + text).slice(-2048);
    });
    createInterface({ input: child.stdout }).on("line", line => {
      try {
        const mark = JSON.parse(line) as Marker;
        marks.push(mark);
        if (bootId === "old" && mark.event === "gate-pending" && !signalled) {
          signalled = true;
          if (!child.kill("SIGTERM")) stop(new Error("Could not terminate fixture"));
        }
      } catch {
        stop(new Error("Invalid fixture marker"));
      }
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (failure || diagnostic) {
        reject(failure ?? new Error(diagnostic));
      } else {
        resolve({ marks, code, signal });
      }
    });
  });
}

it.skipIf(process.platform === "win32")("#1311 does not start shadow after an OFF restart on POSIX", async () => {
  // Gate A is synthetic and left pending only in the old process.
  const old = await runFixture("true", "old");
  expect(old.code).toBeNull();
  expect(old.signal).toBe("SIGTERM");
  const pending = old.marks.filter(mark => mark.event === "gate-pending");
  expect(pending).toHaveLength(1);
  expect(old.marks).toContainEqual(expect.objectContaining({
    event: "[Runtime] termination_signal",
    bootId: "old",
    detail: expect.objectContaining({ signal: "SIGTERM" }),
  }));

  const fresh = await runFixture("false", "new");
  expect(fresh.code).toBe(0);
  expect(fresh.signal).toBeNull();
  expect(fresh.marks).not.toContainEqual(expect.objectContaining({ event: "gate-pending" }));
  expect(fresh.marks.filter(mark => mark.event === "complete")).toEqual([
    expect.objectContaining({
      bootId: "new",
      detail: { sameV1: true, v1: 1, gate: 0, tracked: 0, lookup: 0, stage: 0, sink: 0 },
    }),
  ]);
  // Strict separation and explicit successful exit, not an assertion of drain.
  expect(fresh.marks.every(mark => mark.pid !== pending[0].pid && mark.bootId === "new")).toBe(true);
}, 15000);
