/** @jsxImportSource react */
import { useEffect } from "react";

import { readDenBootstrapConfig } from "../../../app/lib/den";
import { applyBrandAppName } from "../../../app/lib/desktop";
import { useBootState } from "../../shell/boot-state";
import { DitherBackdrop } from "@/components/dither-backdrop";
import { PageTitlebarRegion } from "@/components/page";
import { BbffSignInForm } from "./bbff-signin-form";

export type ForcedSigninPageProps = {
  developerMode: boolean;
};

/**
 * Full-screen sign-in gate rendered when sign-in is required
 * and the user is not yet signed in.
 */
export function ForcedSigninPage({ developerMode: _developerMode }: ForcedSigninPageProps) {
  const { markRouteReady } = useBootState();
  const bootstrap = readDenBootstrapConfig();
  const appName = bootstrap.brandAppName?.trim() || "BBFF Desktop";

  useEffect(() => {
    document.title = appName;
    void applyBrandAppName(appName).catch(() => null);
  }, [appName]);

  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  return (
    <div className="relative min-h-dvh w-full overflow-hidden bg-background text-foreground">
      <DitherBackdrop />
      <PageTitlebarRegion />
      <div className="relative z-10 flex min-h-dvh items-center justify-center px-6 py-16">
        <div className="w-full max-w-[440px] rounded-3xl border border-border bg-background px-8 pb-10 pt-8 shadow-sm">
          <BbffSignInForm
            appName={appName}
            logoUrl={bootstrap.brandLogoUrl ?? null}
          />
        </div>
      </div>
    </div>
  );
}
