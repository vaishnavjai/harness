import assert from "node:assert/strict";
import test from "node:test";

import { classifyBrowserAction } from "./browser-auto-approve.mjs";

const SHOP = "https://shop.example/products";
const verdict = (action, target, url = SHOP) => classifyBrowserAction({ action, target, url });

test("a named control on an ordinary page goes through", () => {
  for (const name of ["Search", "Sign in", "Add to cart", "Next page", "Send message", "Play", "Watch"]) {
    assert.deepEqual(verdict({ type: "click", ref: "e1" }, name), { approve: true }, name);
  }
  assert.deepEqual(verdict({ type: "fill", ref: "e2" }, "Search"), { approve: true });
  assert.deepEqual(verdict({ type: "key", key: "Enter" }, "Search"), { approve: true });
});

test("delete and money names keep asking, in any case and as word starts", () => {
  for (const name of ["Delete account", "REMOVE from list", "Place your order", "Pay $5.00", "Checkout", "Confirm payment", "Buy now", "Refund", "Cancel subscription", "Donate", "Unsubscribe", "Clear history"]) {
    const result = verdict({ type: "click", ref: "e1" }, name);
    assert.equal(result.approve, false, name);
    assert.match(result.reason, /^(delete|money)$/, name);
  }
});

test("card and password fields never get typed into automatically", () => {
  for (const name of ["Card number", "CVV", "Password", "IBAN"]) {
    assert.deepEqual(verdict({ type: "fill", ref: "e1", text: "x" }, name), { approve: false, reason: "sensitive" }, name);
  }
});

test("checkout and payment pages ask for everything, even innocent names", () => {
  for (const url of ["https://shop.example/checkout", "https://shop.example/cart/step2", "https://checkout.shopify.com/a", "https://www.paypal.com/", "https://payments.google.com/", "https://shop.example/Orders"]) {
    for (const action of [{ type: "click", ref: "e1" }, { type: "fill", ref: "e1", text: "x" }, { type: "key", key: "Enter" }]) {
      assert.deepEqual(verdict(action, "Continue", url), { approve: false, reason: "money_page" }, `${action.type} ${url}`);
    }
  }
  assert.equal(verdict({ type: "click", ref: "e1" }, "Continue", "https://cartoons.example/").approve, true, "whole words only");
  assert.deepEqual(verdict({ type: "click", ref: "e1" }, "Continue", "not a url"), { approve: false, reason: "money_page" }, "an unreadable address asks");
});

test("what cannot be judged keeps asking", () => {
  assert.deepEqual(verdict({ type: "click", x: 5, y: 6 }, "position 5, 6"), { approve: false, reason: "no_target" }, "image coordinates");
  assert.deepEqual(verdict({ type: "click", ref: "e1" }, ""), { approve: false, reason: "no_target" }, "unnamed button");
  assert.deepEqual(verdict({ type: "click", ref: "e1" }, undefined), { approve: false, reason: "no_target" });
  assert.deepEqual(verdict({ type: "key", key: "Enter" }, ""), { approve: false, reason: "no_target" }, "unknown focus");
  assert.deepEqual(verdict({ type: "fill", x: 1, y: 2, text: "x" }, ""), { approve: false, reason: "no_target" }, "fill without a reference");
  assert.deepEqual(verdict({ type: "fill", ref: "e1", text: "x" }, ""), { approve: true }, "an unlabeled text field is fine");
});
