/** @jsxImportSource react */
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { isPhoneLinked, isValidPin, phoneErrorKey, type BbffPhoneLinkCode } from "@/app/lib/bbff-phone";
import { useBbffPhone, type UseBbffPhoneOptions } from "./use-bbff-phone";

/** m:ss, never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const fieldClass =
  "h-9 w-40 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-1 focus:ring-ring aria-invalid:border-destructive";

function LinkCodeBlock({ link, busy, onNewCode }: { link: BbffPhoneLinkCode; busy: boolean; onNewCode: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [link.code, link.expiresAt]);
  const remaining = link.expiresAt - now;

  if (remaining <= 0) {
    return (
      <div className="flex flex-col gap-2" data-testid="bbff-phone-code-expired">
        <p className="text-sm text-muted-foreground">{t("bbff_feature.phone.code_expired")}</p>
        <div>
          <Button type="button" size="sm" onClick={onNewCode} disabled={busy}>
            {t("bbff_feature.phone.link")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="bbff-phone-code-block">
      <p className="text-sm text-muted-foreground">{t("bbff_feature.phone.code_instructions")}</p>
      <p className="font-mono text-3xl font-semibold tracking-[0.3em]" data-testid="bbff-phone-code" aria-label={t("bbff_feature.phone.code_label")}>
        {link.code}
      </p>
      <p className="text-xs text-muted-foreground" data-testid="bbff-phone-countdown">
        {t("bbff_feature.phone.code_expires", { time: formatCountdown(remaining) })}
      </p>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={onNewCode} disabled={busy}>
          {t("bbff_feature.phone.new_code")}
        </Button>
      </div>
    </div>
  );
}

export type BbffPhoneSettingsProps = {
  options?: UseBbffPhoneOptions;
};

export function BbffPhoneSettings({ options }: BbffPhoneSettingsProps) {
  const phone = useBbffPhone(options);
  const [busy, setBusy] = useState<"code" | "unlink" | "pin" | null>(null);
  const [confirmingUnlink, setConfirmingUnlink] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pinValue, setPinValue] = useState("");
  const [pinInvalid, setPinInvalid] = useState(false);
  const [pinSaved, setPinSaved] = useState(false);

  /** One change at a time; a failure becomes a short message. Resolves true when it worked. */
  const run = async (kind: "code" | "unlink" | "pin", change: () => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    setBusy(kind);
    setActionError(null);
    try {
      await change();
      return true;
    } catch (error) {
      setActionError(t(phoneErrorKey(error)));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const unlink = async () => {
    setConfirmingUnlink(false);
    await run("unlink", phone.unlink);
  };

  const submitPin = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const pin = pinValue;
    setPinSaved(false);
    if (!isValidPin(pin)) {
      setPinInvalid(true);
      return;
    }
    setPinInvalid(false);
    setPinValue(""); // the field never holds the PIN once it is sent
    if (await run("pin", () => phone.setPin(pin))) setPinSaved(true);
  };

  let body: React.ReactNode;
  if (phone.status === "loading" || (phone.status === "ready" && phone.phone === null)) {
    body = (
      <p className="py-6 text-sm text-muted-foreground" data-testid="bbff-phone-loading">
        {t("bbff_feature.phone.loading")}
      </p>
    );
  } else if (phone.status === "error") {
    body = (
      <div
        className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        data-testid="bbff-phone-error"
      >
        <span>{t(phoneErrorKey(phone.error))}</span>
        <Button type="button" variant="outline" size="xs" onClick={phone.reload} className="ml-3 shrink-0">
          {t("bbff_feature.phone.retry")}
        </Button>
      </div>
    );
  } else {
    const state = phone.phone!;
    const linked = isPhoneLinked(state);
    let phoneBlock: React.ReactNode;
    if (linked) {
      phoneBlock = (
        <div className="flex flex-col gap-2">
          <p className="text-sm" data-testid="bbff-phone-status">
            {t("bbff_feature.phone.status_linked", { last4: state.phoneLast4! })}
          </p>
          {confirmingUnlink ? (
            <div className="flex flex-col gap-2" role="group" data-testid="bbff-phone-unlink-confirm">
              <p className="text-sm text-muted-foreground">{t("bbff_feature.phone.unlink_confirm")}</p>
              <div className="flex gap-2">
                <Button type="button" variant="destructive" size="sm" onClick={() => void unlink()} disabled={busy !== null}>
                  {t("bbff_feature.phone.unlink_yes")}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setConfirmingUnlink(false)}>
                  {t("bbff_feature.phone.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirmingUnlink(true)} disabled={busy !== null}>
                {t("bbff_feature.phone.unlink")}
              </Button>
            </div>
          )}
        </div>
      );
    } else if (state.linkCode) {
      phoneBlock = (
        <LinkCodeBlock link={state.linkCode} busy={busy !== null} onNewCode={() => void run("code", phone.requestCode)} />
      );
    } else {
      phoneBlock = (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground" data-testid="bbff-phone-status">
            {t("bbff_feature.phone.status_not_linked")}
          </p>
          <div>
            <Button type="button" size="sm" onClick={() => void run("code", phone.requestCode)} disabled={busy !== null}>
              {t("bbff_feature.phone.link")}
            </Button>
          </div>
        </div>
      );
    }

    const pinStatus = state.pinLocked ? "locked" : state.pinSet ? "set" : "not_set";
    body = (
      <>
        <section className="flex flex-col gap-3" data-testid="bbff-phone-link-section">
          <h3 className="text-sm font-medium">{t("bbff_feature.phone.link_heading")}</h3>
          {phoneBlock}
        </section>

        <section className="flex flex-col gap-3" data-testid="bbff-phone-pin-section">
          <h3 className="text-sm font-medium">{t("bbff_feature.phone.pin_heading")}</h3>
          <p className="text-xs text-muted-foreground">{t("bbff_feature.phone.pin_help")}</p>
          <p
            className={state.pinLocked ? "text-sm text-destructive" : "text-sm"}
            data-testid="bbff-phone-pin-status"
          >
            {t(`bbff_feature.phone.pin_status_${pinStatus}`)}
          </p>
          <form onSubmit={submitPin} noValidate className="flex flex-wrap items-start gap-2">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t("bbff_feature.phone.pin_label")}
              <input
                name="pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={6}
                value={pinValue}
                onChange={(e) => {
                  setPinValue(e.target.value);
                  setPinInvalid(false);
                  setPinSaved(false);
                }}
                placeholder={t("bbff_feature.phone.pin_placeholder")}
                aria-invalid={pinInvalid || undefined}
                disabled={busy === "pin"}
                className={fieldClass}
                data-testid="bbff-phone-pin-input"
              />
            </label>
            <Button type="submit" size="sm" className="mt-5" disabled={busy !== null}>
              {busy === "pin"
                ? t("bbff_feature.phone.pin_saving")
                : t(state.pinSet ? "bbff_feature.phone.pin_button_change" : "bbff_feature.phone.pin_button_set")}
            </Button>
          </form>
          {pinInvalid && (
            <p className="text-xs text-destructive" data-testid="bbff-phone-pin-invalid">
              {t("bbff_feature.phone.pin_invalid")}
            </p>
          )}
          {pinSaved && (
            <p className="text-xs text-muted-foreground" role="status" data-testid="bbff-phone-pin-saved">
              {t("bbff_feature.phone.pin_saved")}
            </p>
          )}
        </section>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="bbff-phone-settings">
      {actionError && (
        <p className="text-sm text-destructive" role="alert" data-testid="bbff-phone-action-error">
          {actionError}
        </p>
      )}
      {body}
    </div>
  );
}

export default BbffPhoneSettings;
