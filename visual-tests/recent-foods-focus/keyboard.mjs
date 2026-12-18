import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const url = new URL(process.argv[2]);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.protocol, "http:");
async function until(work) {
  for (let i = 0; i < 100; i++) {
    const value = await work();
    if (value) return value;
    await wait(100);
  }
  throw new Error("Chrome or fixture did not become ready");
}
const profile = await mkdtemp(join(tmpdir(), "recent-focus-"));
const chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
  "--headless=new", "--disable-dev-shm-usage", "--disable-background-networking",
  "--no-first-run", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
], { stdio: "inherit" });
const exit = new Promise(resolve => { chrome.once("exit", resolve); chrome.once("error", resolve); });
let ws;
try {
  const port = await until(async () => {
    try { return Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch { return 0; }
  });
  const target = await until(async () => {
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(500) });
      return (await r.json()).find(x => x.type === "page");
    } catch { return null; }
  });
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let next = 0;
  const pending = new Map();
  ws.addEventListener("message", event => {
    const msg = JSON.parse(String(event.data));
    pending.get(msg.id)?.(msg);
  });
  function send(method, params = {}) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + " timed out")); }, 5000);
      pending.set(id, msg => {
        clearTimeout(timer); pending.delete(id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true });
    assert.equal(r.exceptionDetails, undefined);
    return r.result.value;
  }
  async function press(key, code, value, text) {
    const params = { key, code, windowsVirtualKeyCode: value };
    await send("Input.dispatchKeyEvent", text ? { ...params, type: "keyDown", text, unmodifiedText: text } : { ...params, type: "rawKeyDown" });
    await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
  }
  async function readState(role) {
    return evaluate(`(() => {
      const panel = document.querySelector("section");
      return {
        message: panel.querySelector('[role=${JSON.stringify(role)}]')?.textContent ?? null,
        count: panel.querySelector("output")?.textContent ?? null,
        stale: panel.querySelector("output")?.hasAttribute("aria-describedby") ?? false,
        item: panel.querySelector("ul li")?.textContent ?? null,
      };
    })()`);
  }
  function assertPhase(phase, role, actual) {
    const refresh = phase === "refresh";
    assert.deepEqual(actual, {
      message: role === "alert"
        ? (refresh ? "Não foi possível atualizar os recentes. Os dados são da última consulta." : "Não foi possível carregar os alimentos recentes.")
        : (refresh ? "Atualizando alimentos recentes…" : "Carregando alimentos recentes…"),
      count: refresh ? "1" : null,
      stale: refresh,
      item: refresh ? "Alimento sintético" : null,
    }, "fixture phase mismatch: " + phase + "/" + role);
  }
  await send("Page.enable");
  const negative = new URL(url);
  negative.searchParams.set("case", "refresh");
  negative.searchParams.set("fault", "collapse-to-initial");
  await send("Page.navigate", { url: negative.href });
  await until(() => evaluate(`location.href === ${JSON.stringify(negative.href)} && Boolean(document.querySelector("section button"))`));
  const collapsedState = await readState("alert");
  assertPhase("initial", "alert", collapsedState);
  assert.throws(() => assertPhase("refresh", "alert", collapsedState), error =>
    error?.code === "ERR_ASSERTION" && error.message.includes("fixture phase mismatch: refresh/alert"));
  console.log(JSON.stringify({ control: "refresh-collapsed-to-initial", result: "rejected" }));
  for (const phase of ["initial", "refresh"]) {
    for (const [key, code, value, typed] of [["Enter", "Enter", 13, "\r"], [" ", "Space", 32, " "]]) {
      const scenario = new URL(url);
      scenario.searchParams.set("case", phase);
      scenario.searchParams.set("key", code);
      await send("Page.navigate", { url: scenario.href });
      await until(() => evaluate(`location.href === ${JSON.stringify(scenario.href)} && Boolean(document.querySelector("section button"))`));
      assertPhase(phase, "alert", await readState("alert"));
      await press("Tab", "Tab", 9);
      assert.equal(await evaluate("document.activeElement.id"), "before");
      await press("Tab", "Tab", 9);
      assert.equal(await evaluate("document.activeElement === document.querySelector('section button') && document.activeElement.matches(':focus-visible')"), true);
      await press(key, code, value, typed);
      await until(() => evaluate("Boolean(document.querySelector('[role=status]'))"));
      assertPhase(phase, "status", await readState("status"));
      const state = await evaluate(`(() => {
        const h = document.querySelector("section h2");
        const style = getComputedStyle(h);
        return { retries: document.body.dataset.retries, during: document.body.dataset.focusAtRetry,
          visibleDuring: document.body.dataset.visibleAtRetry, after: document.activeElement === h,
          visibleAfter: h.matches(":focus-visible"), outline: style.outlineStyle, width: parseFloat(style.outlineWidth),
          retryStillPresent: Boolean(document.querySelector("section button")) };
      })()`);
      assert.deepEqual([state.retries, state.during, state.visibleDuring, state.after, state.visibleAfter, state.retryStillPresent], ["1", "H2", "true", true, true, false]);
      assert.ok(!["none", "hidden"].includes(state.outline) && state.width > 0, JSON.stringify(state));
      await press("Tab", "Tab", 9);
      assert.equal(await evaluate("document.activeElement.id"), "after");
      console.log(JSON.stringify({ phase, key: code, ...state }));
    }
  }
} finally {
  ws?.close();
  chrome.kill();
  await Promise.race([exit, wait(2000)]);
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
