import { z } from "zod"

export const serviceConnectionKinds = [
  "remote-oauth",
  "remote-key",
  "remote-none",
  "local-program",
  "browser-fallback",
] as const
export const serviceConnectionKindSchema = z.enum(serviceConnectionKinds)
export type ServiceConnectionKind = z.infer<typeof serviceConnectionKindSchema>

const hostSchema = z.string().regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/, "a lower-case hostname")
const httpsUrlSchema = z.url().refine((value) => new URL(value).protocol === "https:", "must be an https URL")
const capabilitiesSchema = z.string().trim().min(1).max(200)
const programRuntimeSchema = z.enum(["npx", "uvx"])
const pinnedVersionArgument = /(@|==)\d+\.\d+\.\d+/

export const serviceConnectionNameSchema = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, "a short lower-case name")

const reviewedBase = {
  id: serviceConnectionNameSchema,
  name: z.string().trim().min(1).max(80),
  aliases: z.array(z.string().trim().min(1).max(80)).max(10),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  capabilities: capabilitiesSchema,
  docsUrl: httpsUrlSchema,
  hosts: z.array(hostSchema).min(1).max(10),
}

/**
 * A service BBFF has reviewed. A local program carries a pinned package and no
 * secret inputs, so the strict shape is what keeps a key or token out of it.
 */
export const reviewedServiceSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ ...reviewedBase, kind: z.literal("remote-oauth"), url: httpsUrlSchema }),
    z.strictObject({
      ...reviewedBase,
      kind: z.literal("remote-key"),
      url: httpsUrlSchema,
      keyHelpUrl: httpsUrlSchema,
      keyLabel: z.string().trim().min(1).max(60),
    }),
    z.strictObject({ ...reviewedBase, kind: z.literal("remote-none"), url: httpsUrlSchema }),
    z.strictObject({
      ...reviewedBase,
      kind: z.literal("local-program"),
      runtime: programRuntimeSchema,
      args: z.array(z.string().min(1).max(200)).min(1).max(8),
    }),
    z.strictObject({ ...reviewedBase, kind: z.literal("browser-fallback"), siteUrl: httpsUrlSchema }),
  ])
  .superRefine((service, context) => {
    const entry = "url" in service ? service.url : "siteUrl" in service ? service.siteUrl : null
    if (entry !== null && !service.hosts.includes(new URL(entry).hostname)) {
      context.addIssue({ code: "custom", path: ["hosts"], message: `hosts must include ${new URL(entry).hostname}` })
    }
    if (service.kind === "local-program" && !service.args.some((argument) => pinnedVersionArgument.test(argument))) {
      context.addIssue({ code: "custom", path: ["args"], message: "a local program must pin its package version" })
    }
  })
export type ReviewedService = z.infer<typeof reviewedServiceSchema>

export const reviewedServicesSchema = z.array(reviewedServiceSchema).superRefine((services, context) => {
  const seen = new Set<string>()
  services.forEach((service, index) => {
    if (seen.has(service.id)) context.addIssue({ code: "custom", path: [index, "id"], message: `duplicate id ${service.id}` })
    seen.add(service.id)
  })
})

export const serviceConnectionCandidateSchema = z.strictObject({
  source: z.enum(["reviewed", "registry", "pasted", "website"]),
  catalogId: serviceConnectionNameSchema.optional(),
  name: z.string().trim().min(1).max(120),
  connectionName: serviceConnectionNameSchema,
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  kind: serviceConnectionKindSchema,
  reviewed: z.boolean(),
  capabilities: z.string().trim().max(400),
  hosts: z.array(hostSchema).min(1).max(10),
  url: httpsUrlSchema.optional(),
  siteUrl: httpsUrlSchema.optional(),
  keyHelpUrl: httpsUrlSchema.optional(),
  keyLabel: z.string().trim().min(1).max(60).optional(),
  publisher: z.string().trim().min(1).max(120).optional(),
  program: z.strictObject({ runtime: programRuntimeSchema, args: z.array(z.string()).min(1).max(8) }).optional(),
})
export type ServiceConnectionCandidate = z.infer<typeof serviceConnectionCandidateSchema>

export const serviceConnectionProposalSchema = z.strictObject({
  ok: z.literal(true),
  kind: z.literal("service-connection-proposal"),
  proposalId: z.string().regex(/^scp_[A-Za-z0-9-]{1,64}$/),
  candidates: z.array(serviceConnectionCandidateSchema).min(1).max(3),
  sourceSessionId: z.string().nullable(),
  note: z.string(),
})
export type ServiceConnectionProposal = z.infer<typeof serviceConnectionProposalSchema>

/** The button texts the connection card shows; the proposal note names them so the model points at real buttons. */
export const serviceConnectionLabels = {
  connect: "Connect",
  signedIn: "I'm signed in",
  open: (name: string) => `Open ${name}`,
} as const

export function serviceConnectionProposalNote(candidates: readonly ServiceConnectionCandidate[]): string {
  const browser = candidates.filter((candidate) => candidate.kind === "browser-fallback")
  const connectable = candidates.length > browser.length
  const steps: string[] = []
  if (browser.length > 0) {
    const opens = browser.map((candidate) => `"${serviceConnectionLabels.open(candidate.name)}"`).join(" or ")
    steps.push(`for a site, the person clicks ${opens}, signs in, then clicks "${serviceConnectionLabels.signedIn}"`)
  }
  if (connectable) steps.push(`for the other options, the person clicks "${serviceConnectionLabels.connect}"`)
  return `Nothing is connected yet; ${steps.join("; ")} on the card.`
}

export const serviceConnectionResolveResultSchema = z.strictObject({
  candidates: z.array(serviceConnectionCandidateSchema).max(3),
})
export type ServiceConnectionResolveResult = z.infer<typeof serviceConnectionResolveResultSchema>

/**
 * What the card sends when the person clicks Connect. A connect request may carry
 * a plain-http MCP URL only so a development server can be tried on this PC; the
 * server still refuses it unless it runs in development mode.
 */
export const serviceConnectCandidateSchema = serviceConnectionCandidateSchema.extend({ url: z.url().optional() })

export const serviceConnectRequestSchema = z.strictObject({
  candidate: serviceConnectCandidateSchema,
  apiKey: z.string().min(1).max(4096).optional(),
  workspaceId: z.string().min(1).max(200).optional(),
  sourceSessionId: z.string().min(1).max(200).nullable().optional(),
})
export type ServiceConnectRequest = z.infer<typeof serviceConnectRequestSchema>

/** The answer to a connect request. It never carries a key or a token. */
export const serviceConnectResultSchema = z.strictObject({
  name: serviceConnectionNameSchema,
  status: z.enum(["connected", "needs_auth", "signed_in"]),
  authorizeUrl: z.url().optional(),
})
export type ServiceConnectResult = z.infer<typeof serviceConnectResultSchema>

export const serviceConnectionSummarySchema = z.strictObject({
  name: serviceConnectionNameSchema,
  displayName: z.string(),
  kind: z.enum(["remote-oauth", "remote-key", "remote-none", "local-program"]),
  reviewed: z.boolean(),
  icon: z.string().optional(),
  status: z.enum(["needs_auth", "connecting", "connected", "reconnect_required"]),
  hosts: z.array(z.string()),
  lastError: z.string().nullable(),
})
export type ServiceConnectionSummary = z.infer<typeof serviceConnectionSummarySchema>

export const serviceConnectionListSchema = z.strictObject({ connections: z.array(serviceConnectionSummarySchema) })
export type ServiceConnectionList = z.infer<typeof serviceConnectionListSchema>

export const SERVICE_CONNECTIONS_CHANGED_EVENT = "harness.service_connections.changed"

export const serviceConnectionsChangedPropertiesSchema = z.strictObject({
  name: serviceConnectionNameSchema,
  status: z.enum(["connected", "failed", "removed"]),
})
export type ServiceConnectionsChangedProperties = z.infer<typeof serviceConnectionsChangedPropertiesSchema>
