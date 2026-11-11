import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createBrowserTaskHost } from "./browser-task.mjs";
import { buildEgressPolicy } from "./egress-policy.mjs";

const PRODUCT = buildEgressPolicy({ mode: "product", supabaseUrl: "https://project.example.test" });
const INTERNAL = buildEgressPolicy({ mode: "internal", supabaseUrl: "https://project.example.test" });
const SESSION = "ses_1";
const SITE_CARD = "Allow this thread to open a new website?";
const THREAD_CARD = "Allow browser control for this thread?";

// A browser task host with fakes for the panel: tabs live in a map, every card is recorded.
/** @param {{ egress?: any, auto?: boolean, answer?: (card: any) => boolean }} [options] */
function setup({ egress = PRODUCT, auto = false, answer = () => true } = {}) {
  const tabs = new Map();
  const owners = new Map();
  const cards = [];
  let next = 0;
  const makeTab = (url) => {
    const tab = { tabId: `t${(next += 1)}`, url, webMcpRevision: 0 };
    tab.view = { webContents: { isDestroyed: () => false, getURL: () => tab.url, stop() {} } };
    tabs.set(tab.tabId, tab);
    owners.set(tab.tabId, SESSION);
    return tab;
  };
  const host = createBrowserTaskHost({
    getTab: (id) => tabs.get(id),
    tabsFor: (sessionId) => [...tabs.values()].filter((tab) => owners.get(tab.tabId) === sessionId),
    ownerOf: (id) => owners.get(id),
    activeFor: () => [...tabs.keys()].at(-1),
    isVisible: () => true,
    enabled: () => true,
    allowed: async () => true,
    openTab: async (url, _sessionId, _signal, onCreated) => {
      const tab = makeTab("about:blank");
      await onCreated(tab);
      tab.url = url;
      return tab;
    },
    navigate: async (tab, url) => { tab.url = url; },
    confirm: async (request) => { cards.push(request); return answer(request); },
    changed() {},
    siteTools: async () => ({}),
    runSiteTool: async () => ({}),
    autoMode: async () => auto,
    egress,
  });
  const open = (url) => host.request({ sessionId: SESSION, operation: "open", args: { url } });
  return { host, cards, open, makeTab, tabs };
}
const titles = (cards) => cards.map((card) => card.title);

describe("agent-opened websites in product mode", () => {
  it("asks once per site per thread, and again for a different site", async () => {
    const { cards, open } = setup();
    assert.equal((await open("https://www.news.example.com/a")).ok, true);
    assert.deepEqual(titles(cards), [THREAD_CARD, SITE_CARD]);
    assert.match(cards[1].message, /example\.com/);
    assert.match(cards[1].detail, /www\.news\.example\.com/);
    assert.equal(cards[1].approveLabel, "Allow this site");
    assert.equal((await open("https://shop.example.com/b")).ok, true);
    assert.equal(cards.length, 2, "same registrable domain: no second card");
    assert.equal((await open("https://other.example.org/")).ok, true);
    assert.deepEqual(titles(cards), [THREAD_CARD, SITE_CARD, SITE_CARD]);
  });

  it("asks even in auto mode, which only skips the thread card", async () => {
    const { cards, open } = setup({ auto: true });
    assert.equal((await open("https://example.com/")).ok, true);
    assert.deepEqual(titles(cards), [SITE_CARD]);
  });

  it("a refusal stops the navigation and the next try asks again", async () => {
    let allow = false;
    const { cards, open, tabs } = setup({ answer: (card) => card.title === THREAD_CARD || allow });
    const refused = await open("https://example.com/");
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "user_denied");
    assert.equal([...tabs.values()].every((tab) => tab.url === "about:blank"), true);
    allow = true;
    assert.equal((await open("https://example.com/")).ok, true);
    assert.deepEqual(titles(cards), [THREAD_CARD, SITE_CARD, SITE_CARD]);
  });

  it("an agent navigation in an existing tab asks too, but loopback and the app's own hosts do not", async () => {
    const { cards, host, makeTab } = setup({ auto: true });
    const tab = makeTab("about:blank");
    const navigate = (url) => host.request({ sessionId: SESSION, operation: "navigate", args: { tabId: tab.tabId, url } });
    assert.equal((await navigate("http://127.0.0.1:5173/")).ok, true);
    assert.equal((await navigate("https://project.example.test/")).ok, true);
    assert.deepEqual(titles(cards), []);
    assert.equal((await navigate("https://example.net/")).ok, true);
    assert.deepEqual(titles(cards), [SITE_CARD]);
  });

  it("two tabs heading to the same new site share one card", async () => {
    const { cards, host, makeTab } = setup({ auto: true });
    const [a, b] = [makeTab("about:blank"), makeTab("about:blank")];
    const go = (tab, url) => host.request({ sessionId: SESSION, operation: "navigate", args: { tabId: tab.tabId, url } });
    const results = await Promise.all([go(a, "https://example.com/1"), go(b, "https://example.com/2")]);
    assert.deepEqual(results.map((result) => result.ok), [true, true]);
    assert.equal(cards.filter((card) => card.title === SITE_CARD).length, 1);
  });

  it("the user's own navigation is exempt: a tab the agent never touched has no guard", () => {
    const { host, makeTab } = setup();
    const tab = makeTab("https://example.com/");
    assert.equal(host.navigationGuard(tab.tabId), null);
  });
});

describe("internal mode", () => {
  it("never shows the site card", async () => {
    const { cards, open } = setup({ egress: INTERNAL, auto: true });
    assert.equal((await open("https://example.com/")).ok, true);
    assert.deepEqual(titles(cards), []);
  });
});
