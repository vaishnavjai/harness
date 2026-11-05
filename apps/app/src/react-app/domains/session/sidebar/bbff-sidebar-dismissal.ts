export function shouldDismissBbffSidebarPointerDown(
  target: Element,
  sidebarContainer: Element | null,
  pillNavigation: Element | null,
) {
  if (sidebarContainer?.contains(target) || pillNavigation?.contains(target)) return false;
  if (target.closest("[data-sidebar-toggle='main'], [data-sidebar-toggle='sidebar']")) return false;
  if (target.closest('[role="menu"], [data-slot="dropdown-menu-content"], [role="dialog"]')) return false;
  return true;
}
