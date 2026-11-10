"use client"

import { useEffect, useState } from "react"
import { CalendarClock } from "lucide-react"
import type { DynamicToolUIPart } from "ai"
import { useNavigate } from "react-router"

import {
  HarnessServerError,
  type ScheduledProposal,
  type ScheduledTaskView,
} from "@/app/lib/harness-server"
import { Button } from "@/components/ui/button"
import { Tool } from "@/components/ui/tool"
import { useScheduledClient } from "@/react-app/domains/scheduled/use-scheduled-client"
import { useWorkspaceMaybe } from "@/react-app/shell/workspace-provider"

type ParsedProposal = {
  proposalId: string
  proposal: ScheduledProposal
  preview: { summary?: string; nextRuns?: number[] }
  sourceSessionId: string | null
}

const ACTIONS = ["create", "update", "pause", "resume", "delete"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Reads a harness_schedule_propose result; null for failed or unrelated output. */
export function parseScheduledProposal(output: unknown): ParsedProposal | null {
  let value = output
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!isRecord(value) || value.ok !== true || value.kind !== "scheduled-task-proposal") return null
  const proposal = value.proposal
  if (typeof value.proposalId !== "string" || !isRecord(proposal) || !ACTIONS.includes(String(proposal.action))) return null
  if (proposal.action === "create" && !(proposal.name && proposal.prompt && proposal.schedule)) return null
  if (proposal.action !== "create" && typeof proposal.taskId !== "string") return null
  const preview = isRecord(value.preview) ? value.preview : {}
  return {
    proposalId: value.proposalId,
    proposal: proposal as ScheduledProposal,
    preview: {
      summary: typeof preview.summary === "string" ? preview.summary : undefined,
      nextRuns: Array.isArray(preview.nextRuns) ? preview.nextRuns.filter((n): n is number => typeof n === "number") : undefined,
    },
    sourceSessionId: typeof value.sourceSessionId === "string" ? value.sourceSessionId : null,
  }
}

export function isScheduledProposalToolPart(part: DynamicToolUIPart): boolean {
  return part.toolName === "harness_schedule_propose"
    && part.state === "output-available"
    && parseScheduledProposal(part.output) !== null
}

type CardState = "pending" | "saving" | "saved" | "cancelled" | "error"

const formatRun = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })

const TITLES: Record<string, string> = {
  create: "Create this scheduled task?",
  update: "Change this scheduled task?",
  pause: "Pause this scheduled task?",
  resume: "Resume this scheduled task?",
  delete: "Delete this scheduled task?",
}

export function ScheduledTaskProposalTool({ part }: { part: DynamicToolUIPart }) {
  const parsed = part.state === "output-available" ? parseScheduledProposal(part.output) : null
  const navigate = useNavigate()
  const client = useScheduledClient()
  // The workspace is renderer state, never something the agent supplies.
  const workspaceId = useWorkspaceMaybe()?.workspaceId?.trim() || ""
  const [state, setState] = useState<CardState>("pending")
  const [message, setMessage] = useState<string | null>(null)
  const [target, setTarget] = useState<ScheduledTaskView | null>(null)
  const [missing, setMissing] = useState(false)
  const proposalId = parsed?.proposalId
  const taskId = parsed?.proposal.taskId

  // A reload must not show an answered card as pending: ask the server what was decided.
  useEffect(() => {
    if (!client || !proposalId) return
    let live = true
    client.listScheduledTasks().then((all) => {
      if (!live) return
      const decided = all.decisions[proposalId]
      if (decided) return setState(decided.state)
      if (taskId) {
        const found = all.tasks.find((task) => task.id === taskId) ?? null
        setTarget(found)
        if (!found) {
          setMissing(true)
          setState("error")
          setMessage("This task no longer exists")
        }
      }
    }).catch(() => undefined)
    return () => { live = false }
  }, [client, proposalId, taskId])

  if (!parsed) return <Tool toolPart={part} title="Proposed a scheduled task" />
  const { proposal, preview } = parsed
  const settled = state === "saved" || state === "cancelled"

  const decide = async (decision: "save" | "cancel") => {
    if (!client) return
    setState("saving")
    setMessage(null)
    try {
      await client.decideScheduledProposal(parsed.proposalId, {
        decision,
        proposal,
        workspaceId,
        ...(parsed.sourceSessionId ? { sourceSessionId: parsed.sourceSessionId } : {}),
      })
      setState(decision === "save" ? "saved" : "cancelled")
    } catch (error) {
      setState("error")
      setMessage(error instanceof HarnessServerError || error instanceof Error ? error.message : "Could not save the scheduled task")
    }
  }

  const name = proposal.name ?? target?.name
  const changes = proposal.action === "update"
    ? [proposal.name && "name", proposal.prompt && "instructions", proposal.schedule && "schedule"].filter(Boolean).join(", ")
    : null

  return (
    <div
      className="my-1 flex flex-col gap-2 rounded-xl border border-border bg-muted/30 p-3 text-sm"
      data-scheduled-proposal=""
      data-state={state}
    >
      <div className="flex items-center gap-2 font-medium">
        <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
        {TITLES[proposal.action]}
      </div>
      {name ? <div className="font-medium">{name}</div> : null}
      {changes ? <div className="text-xs text-muted-foreground">Changes: {changes}</div> : null}
      {proposal.prompt ? <div className="whitespace-pre-wrap text-muted-foreground">{proposal.prompt}</div> : null}
      {preview.summary ? <div>{preview.summary}</div> : null}
      {preview.nextRuns?.length ? (
        <ul className="text-xs text-muted-foreground">
          {preview.nextRuns.map((ms) => <li data-next-run="" key={ms}>Next: {formatRun(ms)}</li>)}
        </ul>
      ) : null}
      {proposal.action === "delete" ? <div className="text-xs text-muted-foreground">Deleting also removes its run history and cannot be undone.</div> : null}
      {proposal.action === "create" ? <div className="text-xs text-muted-foreground">Runs only while Harness is open on this computer.</div> : null}
      {state === "pending" ? <div className="text-xs text-muted-foreground">Nothing changes until you click Save.</div> : null}
      {message ? <div className="text-xs text-destructive" role="alert">{message}</div> : null}
      {state === "saved" ? (
        <div className="flex items-center gap-2">
          <span className="font-medium">Saved</span>
          <Button data-open-scheduled="" size="xs" variant="outline" onClick={() => navigate("/scheduled")}>Open Scheduled</Button>
        </div>
      ) : null}
      {state === "cancelled" ? <div className="text-muted-foreground">Cancelled. Nothing was changed.</div> : null}
      {!settled ? (
        <div className="flex gap-2">
          <Button data-save-scheduled="" size="sm" disabled={state === "saving" || missing || !client} onClick={() => void decide("save")}>
            {state === "saving" ? "Saving..." : "Save"}
          </Button>
          <Button data-cancel-scheduled="" size="sm" variant="outline" disabled={state === "saving" || !client} onClick={() => void decide("cancel")}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  )
}
