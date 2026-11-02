/** @jsxImportSource react */
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { callErrorKey } from "@/app/lib/bbff-calls";
import { BbffCallRow } from "./bbff-call-row";
import { useBbffCalls, type UseBbffCallsOptions } from "./use-bbff-calls";

export type BbffCallsPageProps = {
  options?: UseBbffCallsOptions;
};

export function BbffCallsPage({ options }: BbffCallsPageProps) {
  const calls = useBbffCalls(options);

  let body: React.ReactNode;
  if (calls.status === "loading") {
    body = (
      <p className="py-10 text-center text-sm text-muted-foreground" data-testid="bbff-calls-loading">
        {t("bbff_feature.calls.loading")}
      </p>
    );
  } else if (calls.status === "error") {
    body = (
      <div
        className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        data-testid="bbff-calls-error"
      >
        <span>{t(callErrorKey(calls.error))}</span>
        <Button type="button" variant="outline" size="xs" onClick={calls.reload} className="ml-3 shrink-0">
          {t("bbff_feature.calls.retry")}
        </Button>
      </div>
    );
  } else if (calls.calls.length === 0) {
    body = (
      <div className="flex min-h-[240px] flex-col items-center justify-center p-8 text-center" data-testid="bbff-calls-empty">
        <div className="mb-4 rounded-full bg-muted/50 p-4">
          <Phone className="h-8 w-8 text-muted-foreground/60" />
        </div>
        <p className="max-w-sm text-sm text-muted-foreground">{t("bbff_feature.calls.empty")}</p>
      </div>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2" data-testid="bbff-calls-list">
        {calls.calls.map((call) => (
          <BbffCallRow
            key={call.id}
            call={call}
            playback={calls.playback?.callId === call.id ? calls.playback : null}
            onPlay={calls.play}
          />
        ))}
      </ul>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground" data-testid="bbff-calls-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/50 px-4">
        <Phone className="h-5 w-5 text-muted-foreground" />
        <h1 className="text-base font-semibold">{t("bbff_feature.calls.title")}</h1>
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">{body}</div>
      </div>
    </div>
  );
}

export default BbffCallsPage;
