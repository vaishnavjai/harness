"use client"

import { useState } from "react"
import { Plug } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import type { DynamicToolUIPart } from "ai"
import {
  serviceConnectionLabels,
  serviceConnectionProposalSchema,
  type ServiceConnectionCandidate,
  type ServiceConnectionProposal,
  type ServiceConnectionSummary,
} from "@harness/types/service-connection"

import { HarnessServerError, type HarnessServerClient } from "@/app/lib/harness-server"
import { Button } from "@/components/ui/button"
import { Tool } from "@/components/ui/tool"
import { SERVICE_CONNECTIONS_QUERY_KEY, useServiceConnections } from "@/react-app/domains/connections/service-connections-query"
import { useScheduledClient } from "@/react-app/domains/scheduled/use-scheduled-client"
import { usePlatform } from "@/react-app/kernel/platform"
import { useHarnessControl } from "@/react-app/shell/control/control-provider"
import { useWorkspaceMaybe } from "@/react-app/shell/workspace-provider"

/** Reads a harness_connect_propose result; null for failed or unrelated output. */
export function parseServiceConnectionProposal(output: unknown): ServiceConnectionProposal | null {
  let value = output
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  const parsed = serviceConnectionProposalSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function isServiceConnectionToolPart(part: DynamicToolUIPart): boolean {
  return part.toolName === "harness_connect_propose"
    && part.state === "output-available"
    && parseServiceConnectionProposal(part.output) !== null
}

type RowPhase = "idle" | "busy" | "waiting" | "signed_in" | "error"

type RowProps = {
  candidate: ServiceConnectionCandidate
  client: HarnessServerClient | null
  workspaceId: string
  sourceSessionId: string | null
  connection: ServiceConnectionSummary | undefined
  listVersion: number
}

function CandidateRow({ candidate, client, workspaceId, sourceSessionId, connection, listVersion }: RowProps) {
  const queryClient = useQueryClient()
  const platform = usePlatform()
  const control = useHarnessControl()
  const [phase, setPhase] = useState<RowPhase>("idle")
  const [message, setMessage] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState("")
  const [waitingFrom, setWaitingFrom] = useState(0)

  const isConnected = connection?.status === "connected"
  // Only a list read taken after the sign-in began can say the attempt is gone.
  const waitingLost = phase === "waiting" && connection === undefined && listVersion > waitingFrom
  const state = isConnected ? "connected" : waitingLost ? "error" : phase
  const error = waitingLost ? "Sign-in did not finish. Try again." : message
  const needsKey = candidate.kind === "remote-key"

  const connect = async () => {
    if (!client) return
    const key = needsKey ? apiKey : undefined
    setApiKey("")
    setPhase("busy")
    setMessage(null)
    try {
      const result = await client.connectService({
        candidate,
        ...(key ? { apiKey: key } : {}),
        workspaceId,
        sourceSessionId,
      })
      await queryClient.invalidateQueries({ queryKey: SERVICE_CONNECTIONS_QUERY_KEY })
      if (result.status === "needs_auth" && result.authorizeUrl) {
        platform.openLink(result.authorizeUrl)
        setWaitingFrom(queryClient.getQueryState(SERVICE_CONNECTIONS_QUERY_KEY)?.dataUpdateCount ?? 0)
        setPhase("waiting")
      } else {
        setPhase(result.status === "signed_in" ? "signed_in" : "idle")
      }
    } catch (failure) {
      setPhase("error")
      setMessage(failure instanceof HarnessServerError || failure instanceof Error ? failure.message : "Could not connect")
    }
  }

  const openSite = () => {
    if (!candidate.siteUrl) return
    if (control) void control.executeAction("browser.open_url", { url: candidate.siteUrl })
    else platform.openLink(candidate.siteUrl)
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-2" data-service-candidate={candidate.connectionName} data-state={state}>
      <div className="flex items-center gap-2 font-medium">
        <Plug aria-hidden="true" className="size-4 shrink-0" data-service-icon={candidate.icon ?? ""} />
        {candidate.name}
        <span className="rounded-full border border-border/50 px-2 py-0.5 text-xs font-normal text-muted-foreground">
          {candidate.reviewed ? "Reviewed by BBFF" : "Not reviewed by BBFF"}
        </span>
      </div>
      <div className="text-muted-foreground">{candidate.capabilities}</div>
      <div className="text-xs text-muted-foreground">
        {candidate.program
          ? `Runs a program on this PC (${candidate.program.runtime} ${candidate.program.args.join(" ")})`
          : `Connects to ${candidate.hosts.join(", ")}`}
      </div>
      {error ? <div className="text-xs text-destructive" role="alert">{error}</div> : null}
      {state === "connected" ? <div className="font-medium">Connected</div> : null}
      {state === "signed_in" ? <div className="font-medium">Your assistant has been told you are signed in</div> : null}
      {state === "waiting" ? <div className="text-xs text-muted-foreground">Finish signing in in your browser...</div> : null}
      {state !== "connected" && state !== "signed_in" && state !== "waiting" ? (
        <div className="flex flex-wrap items-center gap-2">
          {needsKey ? (
            <>
              <input
                aria-label={candidate.keyLabel ?? "API key"}
                autoComplete="off"
                className="h-8 w-56 rounded-lg border border-input bg-background px-2 text-sm"
                placeholder={candidate.keyLabel ?? "API key"}
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              {candidate.keyHelpUrl ? (
                <a className="text-xs underline" data-key-help="" href={candidate.keyHelpUrl} rel="noreferrer" target="_blank">
                  Where do I find this?
                </a>
              ) : null}
            </>
          ) : null}
          {candidate.kind === "browser-fallback" ? (
            <>
              <Button data-open-site="" size="sm" variant="outline" onClick={openSite}>{serviceConnectionLabels.open(candidate.name)}</Button>
              <Button data-signed-in="" size="sm" disabled={state === "busy" || !client} onClick={() => void connect()}>
                {serviceConnectionLabels.signedIn}
              </Button>
            </>
          ) : (
            <Button
              data-connect-service=""
              size="sm"
              disabled={state === "busy" || !client || (needsKey && apiKey.trim() === "")}
              onClick={() => void connect()}
            >
              {state === "busy" ? "Connecting..." : serviceConnectionLabels.connect}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function ServiceConnectionTool({ part }: { part: DynamicToolUIPart }) {
  const parsed = part.state === "output-available" ? parseServiceConnectionProposal(part.output) : null
  const client = useScheduledClient()
  const workspaceId = useWorkspaceMaybe()?.workspaceId?.trim() || ""
  const connections = useServiceConnections(client)
  const queryClient = useQueryClient()
  const [dismissed, setDismissed] = useState(false)

  if (!parsed) return <Tool toolPart={part} title="Proposed connecting a service" />

  return (
    <div
      className="my-1 flex flex-col gap-2 rounded-xl border border-border bg-muted/30 p-3 text-sm"
      data-service-proposal=""
      data-state={dismissed ? "dismissed" : "pending"}
    >
      <div className="font-medium">Connect a service?</div>
      {dismissed ? (
        <div className="text-muted-foreground">Not now. Nothing was connected.</div>
      ) : (
        <>
          {parsed.candidates.map((candidate) => (
            <CandidateRow
              candidate={candidate}
              client={client}
              connection={connections.data?.find((item) => item.name === candidate.connectionName)}
              key={candidate.connectionName}
              listVersion={queryClient.getQueryState(SERVICE_CONNECTIONS_QUERY_KEY)?.dataUpdateCount ?? 0}
              sourceSessionId={parsed.sourceSessionId}
              workspaceId={workspaceId}
            />
          ))}
          <div className="text-xs text-muted-foreground">Nothing is connected until you click Connect.</div>
          <div>
            <Button data-dismiss-services="" size="sm" variant="outline" onClick={() => setDismissed(true)}>Not now</Button>
          </div>
        </>
      )}
    </div>
  )
}
