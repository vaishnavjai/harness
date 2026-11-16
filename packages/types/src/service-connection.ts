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

export const serviceConnectionResolveResultSchema = z.strictObject({
  candidates: z.array(serviceConnectionCandidateSchema).max(3),
})
export type ServiceConnectionResolveResult = z.infer<typeof serviceConnectionResolveResultSchema>
