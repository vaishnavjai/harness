/** @jsxImportSource react */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { locationErrorKey, regionRejectionKey, validateRegion } from "@/app/lib/bbff-location";
import { SettingsInset, SettingsNotice, SettingsStack } from "../settings/settings-section";
import { useBbffLocation, type UseBbffLocationOptions } from "./use-bbff-location";

const fieldClass =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-1 focus:ring-ring aria-invalid:border-destructive";

export type BbffLocationSettingsProps = {
  options?: UseBbffLocationOptions;
};

/** Settings > Location: opt in to sharing a typed city or region with the assistant's local-suggestions tool. */
export function BbffLocationSettings({ options }: BbffLocationSettingsProps) {
  const location = useBbffLocation(options);
  const [region, setRegion] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The field starts with the stored region, once per stored value (also after a focus refresh from another device).
  const [filledFor, setFilledFor] = useState<string | null>(null);

  const consent = location.consent;
  const enabled = consent?.enabled === true;
  const storedRegion = enabled ? (consent?.region ?? null) : null;
  if (location.status === "ready" && filledFor !== (storedRegion ?? "")) {
    setFilledFor(storedRegion ?? "");
    setRegion(storedRegion ?? "");
  } else if (location.status !== "ready" && filledFor !== null) {
    // A reload (for example after the signed-in user changed) never carries typed text over.
    setFilledFor(null);
    setRegion("");
    setFieldError(null);
  }

  /** Runs one change with the busy flag; failures become a short typed message (never the region). */
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setActionError(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setActionError(t(locationErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = validateRegion(region);
    if (!checked.ok) {
      setFieldError(t(regionRejectionKey(checked.reason)));
      return;
    }
    setFieldError(null);
    void run(() => location.grant(checked.value));
  };

  let body: React.ReactNode;
  if (location.status === "loading") {
    body = (
      <p className="py-6 text-sm text-muted-foreground" data-testid="bbff-location-loading">
        {t("bbff_feature.location.loading")}
      </p>
    );
  } else if (location.status === "error") {
    body = (
      <div
        className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        data-testid="bbff-location-error"
      >
        <span>{t(locationErrorKey(location.error))}</span>
        <Button type="button" variant="outline" size="xs" onClick={location.reload} className="ml-3 shrink-0">
          {t("bbff_feature.location.retry")}
        </Button>
      </div>
    );
  } else {
    body = (
      <>
        <p className="text-sm font-medium" data-testid="bbff-location-state" data-enabled={enabled ? "true" : "false"}>
          {!enabled
            ? t("bbff_feature.location.state_off")
            : storedRegion
              ? t("bbff_feature.location.state_on", { region: storedRegion })
              : t("bbff_feature.location.state_on_no_region")}
        </p>

        <form onSubmit={submit} noValidate className="flex flex-col gap-3" data-testid="bbff-location-form">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("bbff_feature.location.field_label")}
            <input
              name="region"
              value={region}
              onChange={(e) => {
                setRegion(e.target.value);
                setFieldError(null);
              }}
              placeholder={t("bbff_feature.location.field_placeholder")}
              autoComplete="off"
              aria-invalid={fieldError ? true : undefined}
              className={fieldClass}
            />
            {fieldError && (
              <p className="mt-1 text-xs text-destructive" data-testid="bbff-location-field-error">
                {fieldError}
              </p>
            )}
          </label>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? t("bbff_feature.location.saving") : t(enabled ? "bbff_feature.location.change" : "bbff_feature.location.turn_on")}
            </Button>
            {enabled && (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(location.revoke)}>
                {t("bbff_feature.location.turn_off")}
              </Button>
            )}
          </div>
        </form>

        {(consent?.precise || consent?.hasCoordinates) && (
          <SettingsNotice className="flex items-center justify-between gap-3">
            <span data-testid="bbff-location-precise-notice">{t("bbff_feature.location.precise_notice")}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              className="shrink-0"
              onClick={() => void run(location.dropPrecise)}
            >
              {t("bbff_feature.location.keep_city_only")}
            </Button>
          </SettingsNotice>
        )}
      </>
    );
  }

  return (
    <SettingsStack>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground" data-testid="bbff-location-explainer">
        <p>{t("bbff_feature.location.intro")}</p>
        <ul className="list-disc pl-5">
          <li>{t("bbff_feature.location.point_off")}</li>
          <li>{t("bbff_feature.location.point_stored")}</li>
        </ul>
      </div>
      <SettingsInset className="flex flex-col gap-4">
        {body}
        {actionError && (
          <p className="text-sm text-destructive" role="alert" data-testid="bbff-location-action-error">
            {actionError}
          </p>
        )}
      </SettingsInset>
    </SettingsStack>
  );
}

export default BbffLocationSettings;
