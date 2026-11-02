// Personas ("BBFFs"): user-owned custom assistants stored in `public.bbffs`.
// Every call goes through the data client with the signed-in user's own token,
// so row-level security limits it to that user's rows.

import { BbffDataError, createBbffDataClient, type BbffDataDeps } from "./bbff-data";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "./bbff-session";
import type { SupabaseSession } from "./supabase-auth";

export const PERSONA_ACCENTS = ["emerald", "sky", "violet", "amber", "rose"] as const;
export type PersonaAccent = (typeof PERSONA_ACCENTS)[number];

export type BbffPersona = {
  id: string;
  name: string;
  emoji: string;
  accent: PersonaAccent;
  instructions: string;
  greeting: string;
  voice_enabled: boolean;
  created_at?: string;
};

export type BbffPersonaInput = Omit<BbffPersona, "id" | "created_at">;
export type PersonaField = keyof BbffPersonaInput;

export type PersonaValidation =
  | { ok: true; value: BbffPersonaInput }
  | { ok: false; fields: PersonaField[] };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPersonaId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Same rules as the web app's schema: trimmed name 1..60, emoji 1..8, known accent, instructions <= 4000, greeting <= 500. */
export function validatePersonaInput(raw: Partial<Record<PersonaField, unknown>>): PersonaValidation {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const emoji = typeof raw.emoji === "string" ? raw.emoji.trim() : "";
  const instructions = raw.instructions === undefined ? "" : raw.instructions;
  const greeting = raw.greeting === undefined ? "" : raw.greeting;
  const voiceEnabled = raw.voice_enabled === undefined ? true : raw.voice_enabled;

  const fields: PersonaField[] = [];
  if (name.length < 1 || name.length > 60) fields.push("name");
  if (emoji.length < 1 || emoji.length > 8) fields.push("emoji");
  if (!PERSONA_ACCENTS.includes(raw.accent as PersonaAccent)) fields.push("accent");
  if (typeof instructions !== "string" || instructions.length > 4000) fields.push("instructions");
  if (typeof greeting !== "string" || greeting.length > 500) fields.push("greeting");
  if (typeof voiceEnabled !== "boolean") fields.push("voice_enabled");
  if (fields.length > 0) return { ok: false, fields };

  return {
    ok: true,
    value: {
      name,
      emoji,
      accent: raw.accent as PersonaAccent,
      instructions: instructions as string,
      greeting: greeting as string,
      voice_enabled: voiceEnabled as boolean,
    },
  };
}

/** i18n key of a short message for a failed persona call. */
export function personaErrorKey(error: unknown): string {
  const kind = error instanceof BbffDataError ? error.kind : "server";
  return `bbff_feature.personas.error_${kind}`;
}

export type BbffPersonasApi = {
  list(signal?: AbortSignal): Promise<BbffPersona[]>;
  create(input: BbffPersonaInput): Promise<BbffPersona>;
  update(id: string, input: BbffPersonaInput): Promise<BbffPersona>;
  remove(id: string): Promise<void>;
};

const TABLE = "bbffs";
const COLUMNS = "id,name,emoji,accent,instructions,greeting,voice_enabled,created_at";

function jwtSubject(token: string | undefined): string | null {
  try {
    const payload = JSON.parse(atob(token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload?.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/** The user id of a session: its `user.id`, else the access token's `sub` claim. */
export function sessionUserId(session: SupabaseSession | null | undefined): string | null {
  if (!session) return null;
  return session.user?.id || jwtSubject(session.accessToken);
}

/** The owner id comes from the signed-in session, never from the form. */
async function signedInUserId(provider: AccessTokenProvider): Promise<string> {
  let session: SupabaseSession | null;
  try {
    session = await provider.getSession();
  } catch {
    throw new BbffDataError("network");
  }
  const id = sessionUserId(session);
  if (!id) throw new BbffDataError("unauthorized", undefined, "Not signed in.");
  return id;
}

function checkedInput(input: BbffPersonaInput): BbffPersonaInput {
  const result = validatePersonaInput(input);
  if (!result.ok) throw new BbffDataError("bad_request", undefined, "Invalid BBFF.");
  return result.value;
}

function checkedId(id: string): string {
  if (!isPersonaId(id)) throw new BbffDataError("bad_request", undefined, "Invalid BBFF id.");
  return id;
}

export function createBbffPersonasApi(deps?: BbffDataDeps): BbffPersonasApi {
  const client = createBbffDataClient(deps);
  const tokens = () => deps?.tokenProvider ?? getSharedAccessTokenProvider();

  return {
    list(signal) {
      return client.select<BbffPersona>(TABLE, { columns: COLUMNS, order: { column: "created_at" }, signal });
    },

    async create(input) {
      const value = checkedInput(input);
      const userId = await signedInUserId(tokens());
      const [row] = await client.insert<BbffPersona>(TABLE, { ...value, user_id: userId }, { columns: COLUMNS });
      if (!row) throw new BbffDataError("server");
      return row;
    },

    async update(id, input) {
      const value = checkedInput(input);
      const [row] = await client.update<BbffPersona>(
        TABLE,
        { ...value, updated_at: new Date().toISOString() },
        { filters: { id: { eq: checkedId(id) } }, columns: COLUMNS },
      );
      // RLS hides rows of other users, so an empty result means "not yours or gone".
      if (!row) throw new BbffDataError("not_found");
      return row;
    },

    async remove(id) {
      await client.delete(TABLE, { filters: { id: { eq: checkedId(id) } }, columns: "id" });
    },
  };
}
