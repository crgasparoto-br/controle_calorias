import OpenAI from "openai";
import { executeWithPolicy } from "./ai/policyExecutor";
import { describe, expect, it, vi } from "vitest";
import { OpenAiProvider } from "./aiProvider";
import { createOpenAiClient } from "./openaiClient";

vi.mock("./env", () => ({
  ENV: new Proxy({}, { get() { throw new Error("Use only the synthetic configuration"); } }),
}));

type SdkOptions = NonNullable<ConstructorParameters<typeof OpenAI>[0]>;
type FetchInit = Pick<RequestInit, "method" | "signal">;
const origin = "https://sdk-transport-test.invalid";
const request = { model: "synthetic", input: "synthetic" };

function accepted() {
  return new Response(JSON.stringify({ id: "resp_fixture", object: "response", output: [] }), {
    status: 200, headers: { "content-type": "application/json" },
  });
}

function unavailable() {
  return new Response(JSON.stringify({ error: { message: "synthetic" } }), {
    status: 503, headers: { "content-type": "application/json", "retry-after-ms": "10" },
  });
}

function waitForSdkAbort(init: FetchInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(Object.assign(new Error("synthetic deadline"), { name: "AbortError" }));
    const signal = init.signal;
    if (!signal) return reject(new Error("SDK did not supply a signal"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function fixture(
  reply: (attempt: number, init: FetchInit) => Response | Promise<Response>,
  maxRetries?: number,
) {
  const counts = { adapterCalls: 0, fetchAttempts: 0 };
  const provider = new OpenAiProvider(() => createOpenAiClient({
    apiKey: "synthetic-not-a-credential",
    baseURL: origin + "/v1",
    createClient(options) {
      expect(options?.maxRetries).toBeUndefined();
      const fetch = (async (url: string, init: FetchInit) => {
        expect(new URL(url).origin).toBe(origin);
        expect(init.method).toBe("POST");
        return reply(++counts.fetchAttempts, init);
      }) as unknown as SdkOptions["fetch"];
      return new OpenAI({
        ...options,
        timeout: 100,
        ...(maxRetries === undefined ? {} : { maxRetries }),
        fetch,
      });
    },
  }));
  return {
    counts,
    call(signal?: AbortSignal) {
      counts.adapterCalls++;
      return provider.createTextResponse(request, signal ? { signal } : undefined);
    },
  };
}

describe("OpenAI SDK transport attempts from one application adapter call", () => {
  it("counts one fetch when the first response succeeds", async () => {
    const run = fixture(accepted);
    await expect(run.call()).resolves.toMatchObject({ id: "resp_fixture" });
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 1 });
  });

  it("distinguishes a timeout retried within a successful adapter call", async () => {
    const run = fixture((n, init) => n === 1 ? waitForSdkAbort(init) : accepted());
    await expect(run.call()).resolves.toMatchObject({ id: "resp_fixture" });
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 2 });
  });

  it("counts two fetches on one successful call after a transient response", async () => {
    const run = fixture(n => n === 1 ? unavailable() : accepted());
    await expect(run.call()).resolves.toMatchObject({ id: "resp_fixture" });
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 2 });
  });

  it("does not confuse a caller cancellation with an internal SDK timeout", async () => {
    const run = fixture(accepted);
    await expect(run.call(AbortSignal.abort())).rejects.toBeInstanceOf(OpenAI.APIUserAbortError);
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 0 });
  });

  it.each([1, 2])("preserves %i already-started fetch attempts after caller cancellation", async (stopAt) => {
    const controller = new AbortController();
    let observeFetch!: () => void;
    const fetchStarted = new Promise<"started">(resolve => {
      observeFetch = () => resolve("started");
    });
    const run = fixture((n, init) => {
      if (n < stopAt) return unavailable();
      observeFetch();
      return waitForSdkAbort(init);
    });

    const outcome = run.call(controller.signal).then(
      () => ({ kind: "resolved" as const }),
      error => ({ kind: "rejected" as const, error }),
    );
    expect(await Promise.race([fetchStarted, outcome])).toBe("started");
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: stopAt });
    controller.abort();
    const result = await outcome;
    if (result.kind !== "rejected") throw new Error("Expected caller cancellation");
    expect(result.error).toBeInstanceOf(OpenAI.APIUserAbortError);
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: stopAt });
  });

  it("removes the second fetch in the explicit retry-disabled test control", async () => {
    const run = fixture(n => n === 1 ? unavailable() : accepted(), 0);
    await expect(run.call()).rejects.toMatchObject({ status: 503 });
    expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 1 });
  });
});

describe("application deadline while the SDK is waiting to retry", () => {
  it.each([100, 600])("honors the synthetic cancellation grace of %i ms", async (abortGraceMs) => {
    vi.useFakeTimers();
    try {
      const events: string[] = [];
      const run = fixture(n => {
        events.push(`fetch:${n}`);
        return n === 1 ? new Response(null, { status: 503, headers: { "retry-after-ms": "500" } })
          : new Response(JSON.stringify({
            id: "resp_policy_fixture", object: "response",
            output: [{ type: "message", content: [{ type: "output_text", text: "synthetic" }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
      });
      const fallback = vi.fn(async () => accepted());
      let settled = false;
      const outcome = executeWithPolicy({
        state: "ready", maxAttempts: 2, timeoutMs: 100, fallback: { effectivelyEnabled: true },
      }, ({ attempt, signal }) => {
        events.push(`app:${attempt}`);
        return run.call(signal);
      }, async () => {
        await fallback();
        throw new Error("Unexpected fallback");
      }, {
        abortGraceMs,
        onAttemptComplete: ({ result }) => {
          events.push(result.status === "success" ? "done:success" : `done:${result.error.code}`);
        },
      }).then(
        result => { settled = true; return { result }; },
        error => { settled = true; return { error }; },
      );
      await vi.advanceTimersByTimeAsync(199);
      expect(settled).toBe(false);
      expect(events).toEqual(["app:1", "fetch:1"]);
      await vi.advanceTimersByTimeAsync(1);
      if (abortGraceMs === 100) {
        expect(settled).toBe(true);
        expect(await outcome).toMatchObject({ error: { code: "abort_not_acknowledged" } });
        await vi.advanceTimersByTimeAsync(300);
        expect(run.counts).toEqual({ adapterCalls: 1, fetchAttempts: 1 });
        expect(events).toEqual(["app:1", "fetch:1", "done:abort_not_acknowledged"]);
      } else {
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(299);
        expect(events).toEqual(["app:1", "fetch:1"]);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        expect(await outcome).toMatchObject({ result: { attempts: 2, usedFallback: false, source: "primary_retry" } });
        expect(run.counts).toEqual({ adapterCalls: 2, fetchAttempts: 2 });
        expect(events).toEqual(["app:1", "fetch:1", "done:timeout", "app:2", "fetch:2", "done:success"]);
      }
      expect(fallback).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
