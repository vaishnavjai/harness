/** @jsxImportSource react */
import { useCallback, useState, type FormEvent } from "react";

import { isSupabaseConfigured, readSupabaseConfig } from "../../../app/lib/supabase-config";
import { resolveExtensionIconSrc } from "../../design-system/extension-icon-src";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBbffAuth } from "./bbff-auth-provider";
import { getBbffSignInErrorText } from "./bbff-auth-state";

export type BbffSignInFormProps = {
  appName?: string;
  logoUrl?: string | null;
  isConfigured?: boolean;
};

export function isSignInSubmitDisabled(args: {
  busy: boolean;
  email: string;
  password: string;
}): boolean {
  return args.busy || !args.email.trim() || !args.password;
}

export function BbffSignInForm({
  appName = "BBFF Desktop",
  logoUrl,
  isConfigured: isConfiguredProp,
}: BbffSignInFormProps) {
  const configured = isConfiguredProp ?? isSupabaseConfigured(readSupabaseConfig());
  const auth = useBbffAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (isSignInSubmitDisabled({ busy, email, password })) return;

      setBusy(true);
      setErrorText(null);

      try {
        const result = await auth.signIn(email, password);
        if (!result.ok) {
          // Clear password field after a failed attempt
          setPassword("");
          setErrorText(result.error.text);
        }
        // On success, the gate's existing logic moves the person to /session
      } catch {
        setPassword("");
        setErrorText(getBbffSignInErrorText("server"));
      } finally {
        setBusy(false);
      }
    },
    [auth, busy, email, password],
  );

  if (!configured) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-2.5">
          <img
            src={logoUrl ?? resolveExtensionIconSrc("/harness-mark.svg")}
            alt=""
            width={26}
            height={26}
            className={`max-h-[26px] shrink-0 object-contain object-left ${logoUrl ? "" : "dark:invert"}`}
            aria-hidden="true"
          />
          <span className="text-[15px] font-semibold tracking-tight text-foreground">
            {appName}
          </span>
        </div>
        <div className="space-y-3">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Sign in
          </h1>
          <div
            role="alert"
            className="rounded-xl border border-muted bg-muted/40 px-3.5 py-3 text-xs text-muted-foreground"
          >
            {getBbffSignInErrorText("not_configured")}
          </div>
        </div>
      </div>
    );
  }

  const submitDisabled = isSignInSubmitDisabled({ busy, email, password });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2.5">
        <img
          src={logoUrl ?? resolveExtensionIconSrc("/harness-mark.svg")}
          alt=""
          width={26}
          height={26}
          className={`max-h-[26px] shrink-0 object-contain object-left ${logoUrl ? "" : "dark:invert"}`}
          aria-hidden="true"
        />
        <span className="text-[15px] font-semibold tracking-tight text-foreground">
          {appName}
        </span>
      </div>

      <div className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          Welcome to {appName}
        </h1>
        <p className="text-sm text-muted-foreground">
          Sign in to your account to continue
        </p>
      </div>

      {errorText ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          {errorText}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="bbff-email">Email</Label>
          <Input
            id="bbff-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
            placeholder="name@example.com"
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="bbff-password">Password</Label>
          <div className="relative">
            <Input
              id="bbff-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              placeholder="••••••••"
              className="pr-16"
              required
            />
            <button
              type="button"
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
        </div>

        <Button
          type="submit"
          disabled={submitDisabled}
          className="w-full text-sm font-semibold"
        >
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <p className="text-center text-xs text-muted-foreground">
        Need an account? Ask your administrator.
      </p>
    </div>
  );
}
