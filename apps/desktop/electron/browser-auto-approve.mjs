// Auto mode for the built-in browser: which clicks, typing and key presses may go
// through without the "Allow browser action?" card. Fail-closed, like the server's
// classifier in apps/server/src/auto-mode.ts (keep the delete and money words in step).
//
// Honest limit: the decision uses only the control's visible name and the page
// address. A button with an innocent name that spends money, or a link whose name
// hides where it goes, is NOT stopped.

const DELETE_WORDS = [
  "delete", "remove", "destroy", "drop", "purge", "wipe", "erase", "truncate", "clear", "unlink", "revoke",
  "deactivate", "unsubscribe",
];
const MONEY_WORDS = [
  "cancel", "buy", "purchase", "order", "checkout", "pay", "payment", "charge", "refund", "transfer", "withdraw",
  "deposit", "subscribe", "subscription", "invoice", "bid", "trade", "donate", "upgrade",
];
// Card and security fields: typing into them is never automatic.
const SENSITIVE_WORDS = ["password", "passcode", "card", "cvv", "cvc", "iban", "ssn", "routing"];
// Whole words in the page address (host and path) that mean money moves there.
const MONEY_PAGE_WORDS = new Set([
  "checkout", "cart", "basket", "payment", "payments", "pay", "billing", "invoice", "invoices", "order", "orders",
  "purchase", "subscribe", "subscription", "subscriptions", "donate", "wallet", "paypal", "stripe", "bank", "banking",
  "transfer", "withdraw", "deposit", "buy",
]);

/** Lowercase tokens split on punctuation, whitespace and camelCase boundaries. */
function tokens(text) {
  return String(text)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
// A word matches the start of a token, so `payments` and `deleted` stop too.
const hasWord = (list, words) => list.some((token) => words.some((word) => token.startsWith(word)));

function moneyPage(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return true; }
  return tokens(`${parsed.hostname} ${parsed.pathname}`).some((token) => MONEY_PAGE_WORDS.has(token));
}

/**
 * @param {{ action: { type?: string, ref?: string }, target?: string, url: string }} request
 *   `target` is the name of the clicked or typed-into control, or for a key press the
 *   name of the focused control. Empty means unknown.
 * @returns {{ approve: true } | { approve: false, reason: "money_page" | "no_target" | "delete" | "money" | "sensitive" }}
 */
export function classifyBrowserAction({ action, target, url }) {
  if (moneyPage(url)) return { approve: false, reason: "money_page" };
  const name = String(target ?? "").trim();
  // Typing into an unlabeled field is harmless. A click or key on something unnamed, or a click at
  // image coordinates, cannot be judged.
  const judgeable = action.type === "fill" ? Boolean(action.ref) : Boolean(name) && (action.type !== "click" || Boolean(action.ref));
  if (!judgeable) return { approve: false, reason: "no_target" };
  const words = tokens(name);
  if (hasWord(words, DELETE_WORDS)) return { approve: false, reason: "delete" };
  if (hasWord(words, MONEY_WORDS)) return { approve: false, reason: "money" };
  if (hasWord(words, SENSITIVE_WORDS)) return { approve: false, reason: "sensitive" };
  return { approve: true };
}
