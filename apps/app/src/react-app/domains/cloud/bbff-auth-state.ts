import type { SupabaseAuthErrorKind, SupabaseSession } from "../../../app/lib/supabase-auth";

export type BbffAuthStatus = "checking" | "signed_in" | "signed_out";

export type BbffUser = {
  id: string;
  email: string;
};

export type BbffSignInError = {
  kind: SupabaseAuthErrorKind;
  text: string;
};

export const BBFF_SIGN_IN_ERROR_MESSAGES: Record<SupabaseAuthErrorKind, string> = {
  invalid_credentials: "Wrong email or password.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  network: "Could not reach the service. Check your connection.",
  server: "The service had a problem. Please try again.",
  not_configured: "This build has no sign-in service configured.",
  session_expired: "Your session has expired. Please sign in again.",
};

export function getBbffSignInErrorText(kind: SupabaseAuthErrorKind): string {
  return BBFF_SIGN_IN_ERROR_MESSAGES[kind] ?? "The service had a problem. Please try again.";
}

export function createBbffSignInError(kind: SupabaseAuthErrorKind): BbffSignInError {
  return {
    kind,
    text: getBbffSignInErrorText(kind),
  };
}

export type BbffAuthState = {
  status: BbffAuthStatus;
  user: BbffUser | null;
};

export const initialBbffAuthState: BbffAuthState = {
  status: "checking",
  user: null,
};

export function resolveBbffAuthState(
  session: Pick<SupabaseSession, "user"> | null | undefined,
): BbffAuthState {
  if (session) {
    return {
      status: "signed_in",
      user: session.user ? { id: session.user.id, email: session.user.email } : null,
    };
  }
  return {
    status: "signed_out",
    user: null,
  };
}

export function transitionBbffAuthState(
  _current: BbffAuthState,
  session: Pick<SupabaseSession, "user"> | null | undefined,
): BbffAuthState {
  return resolveBbffAuthState(session);
}

export function validateSignInCredentials(email: string, password: string): {
  valid: boolean;
  trimmedEmail: string;
} {
  const trimmed = email.trim();
  if (!trimmed || !password) {
    return { valid: false, trimmedEmail: trimmed };
  }
  return { valid: true, trimmedEmail: trimmed };
}
