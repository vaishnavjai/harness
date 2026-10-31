import { describe, expect, test } from "bun:test";

import { signedInRoute } from "../src/react-app/shell/den-signin-routing";

describe("signed-in routing", () => {
  test("sends organization members directly to chat", () => {
    expect(signedInRoute("org-returning")).toBe("/session");
    expect(signedInRoute("  org-returning  ")).toBe("/session");
  });

  test("sends users without an organization to chat", () => {
    expect(signedInRoute(null)).toBe("/session");
    expect(signedInRoute("  ")).toBe("/session");
  });

  test("sends users with pending org selection to chat", () => {
    expect(signedInRoute(null, { orgSelectionPending: true })).toBe("/session");
    // Pending wins even if a background layer already wrote a default org id.
    expect(signedInRoute("org-default", { orgSelectionPending: true })).toBe("/session");
    expect(signedInRoute("org-default", { orgSelectionPending: false })).toBe("/session");
  });
});
