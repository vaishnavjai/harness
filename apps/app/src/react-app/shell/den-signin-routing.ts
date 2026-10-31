/**
 * Where a signed-in user lands.
 */
export function signedInRoute(
  _activeOrgId?: string | null | undefined,
  _options?: { orgSelectionPending?: boolean },
): "/session" {
  return "/session";
}
