import { createBbffChatStore as createUserStore } from "../src/app/lib/bbff-chat-store";

export const TEST_OWNER = "owner";

/** A chat store of the default test user over the given storage. */
export function createBbffChatStore(opts?: Parameters<typeof createUserStore>[0]) {
  return createUserStore({ userId: TEST_OWNER, ...opts });
}
