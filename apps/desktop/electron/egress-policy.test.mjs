import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_EGRESS_MODE,
  PRODUCT_LITERAL_HOSTS,
  PRODUCT_UPDATER_ENABLED,
  browserEgressDecision,
  buildEgressPolicy,
  egressAllowed,
  guardElectronNet,
  resolveEgressMode,
} from "./egress-policy.mjs";

const SUPABASE = "https://project.example.test";

describe("buildEgressPolicy", () => {
  it("product mode allows the Supabase host taken from the config, plus the listed literals", () => {
    const policy = buildEgressPolicy({ mode: "product", supabaseUrl: SUPABASE });
    assert.equal(policy.mode, "product");
    assert.deepEqual(policy.hosts, ["project.example.test", ...PRODUCT_LITERAL_HOSTS]);
    assert.ok(policy.hosts.includes("api.elevenlabs.io"));
    assert.ok(policy.hosts.includes("registry.modelcontextprotocol.io"));
  });

  it("internal mode has no host list", () => {
    const policy = buildEgressPolicy({ mode: "internal", supabaseUrl: SUPABASE });
    assert.equal(policy.mode, "internal");
    assert.deepEqual(policy.hosts, []);
  });

  it("product mode without a Supabase URL falls back to internal", () => {
    assert.equal(buildEgressPolicy({ mode: "product", supabaseUrl: "" }).mode, "internal");
    assert.equal(buildEgressPolicy({ mode: "product" }).mode, "internal");
  });

  it("updates are off in product mode and unchanged in internal mode", () => {
    assert.equal(PRODUCT_UPDATER_ENABLED, false);
    assert.equal(buildEgressPolicy({ mode: "product", supabaseUrl: SUPABASE }).updatesEnabled, false);
    assert.equal(buildEgressPolicy({ mode: "internal", supabaseUrl: SUPABASE }).updatesEnabled, true);
  });
});

describe("resolveEgressMode", () => {
  it("only the exact string internal selects internal; a missing or odd value is the default (product)", () => {
    assert.equal(DEFAULT_EGRESS_MODE, "product");
    assert.equal(resolveEgressMode({ configMode: "internal" }), "internal");
    for (const configMode of [undefined, "", "product", "Internal", " internal", "INTERNAL", "off", 1, null]) {
      assert.equal(resolveEgressMode({ configMode }), "product", String(configMode));
    }
  });

  it("the environment override applies only when the app is not packaged", () => {
    assert.equal(resolveEgressMode({ configMode: undefined, envMode: "internal", isPackaged: false }), "internal");
    assert.equal(resolveEgressMode({ configMode: undefined, envMode: "internal", isPackaged: true }), "product");
    assert.equal(resolveEgressMode({ configMode: "internal", envMode: "product", isPackaged: false }), "product");
  });
});

describe("egressAllowed", () => {
  const product = buildEgressPolicy({ mode: "product", supabaseUrl: SUPABASE });
  const allow = (url) => egressAllowed(product, url);

  it("loopback in every spelling is allowed", () => {
    for (const url of ["http://127.0.0.1:8787/x", "http://localhost:5173/", "ws://[::1]:9/", "http://app.localhost/", "http://127.8.9.10/", "http://[::1]/"]) {
      assert.equal(allow(url), true, url);
    }
  });

  it("https and wss to an allowed host pass; http and ws to it do not", () => {
    assert.equal(allow("https://project.example.test/functions/v1/bbff-model"), true);
    assert.equal(allow("wss://project.example.test/realtime/v1/websocket"), true);
    assert.equal(allow("wss://api.elevenlabs.io/v1/convai/conversation"), true);
    assert.equal(allow("https://registry.modelcontextprotocol.io/v0.1/servers?search=notion"), true);
    assert.equal(allow("http://project.example.test/x"), false);
    assert.equal(allow("ws://project.example.test/x"), false);
  });

  it("other hosts, look-alikes and unparsable input are blocked", () => {
    for (const url of ["https://example.com/", "https://project.example.test.evil.com/", "https://evil.com/project.example.test", "https://sub.project.example.test/", "not a url", ""]) {
      assert.equal(allow(url), false, url);
    }
  });

  it("non-network schemes pass", () => {
    for (const url of ["data:text/plain,a", "blob:file:///1", "file:///app/index.html"]) assert.equal(allow(url), true, url);
  });

  it("internal mode allows everything", () => {
    const internal = buildEgressPolicy({ mode: "internal", supabaseUrl: SUPABASE });
    for (const url of ["https://example.com/", "http://example.com/", "wss://x.test/"]) assert.equal(egressAllowed(internal, url), true, url);
  });

  it("accepts URL and Request-like objects", () => {
    assert.equal(allow(new URL("https://example.com/")), false);
    assert.equal(allow({ url: "https://project.example.test/a" }), true);
  });
});

describe("guardElectronNet", () => {
  const policy = buildEgressPolicy({ mode: "product", supabaseUrl: SUPABASE });

  it("a blocked request throws egress_blocked, records once per call and never reaches the real fetch", async () => {
    let calls = 0;
    const blocked = [];
    const guarded = guardElectronNet({ fetch: async () => { calls++; return "ok"; } }, policy, { blocked: (...args) => blocked.push(args) });
    await assert.rejects(() => guarded.fetch("https://other.example.com/a?token=secret"), (/** @type {any} */ error) => {
      assert.equal(error.code, "egress_blocked");
      assert.ok(!String(error.message).includes("secret"));
      return true;
    });
    assert.equal(calls, 0);
    assert.deepEqual(blocked, [["other.example.com", "fetch", "main-fetch"]]);
  });

  it("an allowed request passes through with its arguments", async () => {
    const seen = [];
    const guarded = guardElectronNet({ fetch: async (...args) => { seen.push(args); return "ok"; } }, policy, { blocked: () => assert.fail("not blocked") });
    assert.equal(await guarded.fetch("https://project.example.test/a", { method: "POST" }), "ok");
    assert.deepEqual(seen, [["https://project.example.test/a", { method: "POST" }]]);
  });

  it("exposes only fetch and works when detached from the guard", async () => {
    const guarded = guardElectronNet(/** @type {any} */ ({ fetch: async () => "ok", request: () => assert.fail("not exposed") }), policy, { blocked: () => {} });
    assert.deepEqual(Object.keys(guarded), ["fetch"]);
    const { fetch } = guarded;
    assert.equal(await fetch("http://127.0.0.1:1/"), "ok");
  });
});

describe("main.mjs wiring", () => {
  const source = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");

  it("the raw Electron net is used only to build the guard", () => {
    const uses = source.split("\n").filter((line) => line.includes("rawElectronNet"));
    assert.equal(uses.length, 2, uses.join("\n"));
    assert.ok(uses.some((line) => line.includes("guardElectronNet(rawElectronNet")));
  });

  it("hands the mode and the allow-list to the in-process server through the environment", () => {
    assert.match(source, /process\.env\.HARNESS_EGRESS_MODE\s*=/);
    assert.match(source, /process\.env\.HARNESS_EGRESS_ALLOW\s*=/);
  });

  it("the updater activation check also refuses in product mode, and only the updater uses it", () => {
    const body = source.slice(source.indexOf("function assertUpdaterAllowed()"), source.indexOf("async function handleDesktopInvoke"));
    assert.ok(body.length > 20, "assertUpdaterAllowed is defined");
    assert.match(body, /assertDesktopActivation()/);
    assert.match(body, /updates_off_in_product_mode/);
    assert.match(source, /assertActivation: assertUpdaterAllowed/);
  });
});

describe("main.mjs window and browser wiring", () => {
  const source = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");

  it("passes the policy to the CSP and to the window boundary", () => {
    assert.match(source, /installAppCsp\(session\.defaultSession, \{[^}]*egress: EGRESS_POLICY/s);
    assert.match(source, /installAppWindowNetworkBoundary\(\{[^}]*policy: EGRESS_POLICY/s);
  });

  it("the browser panel records its hosts before the enforcement flag returns", () => {
    const start = source.indexOf("checkPolicy: async (input) => {");
    const record = source.indexOf('egressRecorder.egress(', start);
    const flag = source.indexOf("if (!DESKTOP_POLICY_ENFORCEMENT_ENABLED) return;", start);
    assert.ok(start > 0 && record > start && flag > start, "found checkPolicy, the record and the flag");
    assert.ok(record < flag, "the browser record comes first");
    assert.match(source.slice(record, record + 80), /"browser"/);
  });
});

describe("browserEgressDecision", () => {
  const product = buildEgressPolicy({ mode: "product", supabaseUrl: SUPABASE });
  const internal = buildEgressPolicy({ mode: "internal", supabaseUrl: SUPABASE });

  it("product mode asks about a new site and names it by its registrable domain", () => {
    assert.deepEqual(browserEgressDecision(product, "https://www.news.example.com/a?x=1"), { ask: true, site: "example.com", host: "www.news.example.com" });
    assert.equal(browserEgressDecision(product, "https://a.b.example.co.uk/").site, "example.co.uk");
    assert.equal(browserEgressDecision(product, "http://example.org/").site, "example.org");
    assert.equal(browserEgressDecision(product, "https://203.0.113.9/").site, "203.0.113.9");
  });

  it("loopback, the app's own hosts, non-web schemes and unparsable input are not asked about", () => {
    for (const url of ["http://127.0.0.1:5173/", "http://localhost/", "https://project.example.test/", "https://api.elevenlabs.io/", "about:blank", "data:text/html,a", "not a url"]) {
      assert.equal(browserEgressDecision(product, url).ask, false, url);
    }
  });

  it("internal mode never asks", () => {
    assert.equal(browserEgressDecision(internal, "https://example.com/").ask, false);
    assert.equal(browserEgressDecision(undefined, "https://example.com/").ask, false);
  });
});

describe("main.mjs and browser-panel.mjs browser wiring", () => {
  const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");

  it("the policy reaches the browser task host", () => {
    assert.match(read("main.mjs"), /createBrowserPanel\(\{[^]*?egress: EGRESS_POLICY/);
    assert.match(read("browser-panel.mjs"), /createBrowserTaskHost\(\{[^]*?egress/);
  });
});
