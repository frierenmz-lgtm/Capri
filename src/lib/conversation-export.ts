import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";

export const CONVERSATION_EXPORT_PAGE_SIZE = 500;

export type ConversationExportThread = Pick<
  Database["public"]["Tables"]["threads"]["Row"],
  "id" | "title" | "created_at"
>;

export type ConversationExportMessage = Pick<
  Database["public"]["Tables"]["messages"]["Row"],
  "id" | "message_id" | "thread_id" | "role" | "parts" | "created_at"
>;

export type ExportAttachment = { name: string; mimeType: string };
export type ExportSource = { title: string | null; url: string };
export type ExportMessage = {
  id: string;
  createdAt: string;
  role: string;
  content: string;
  attachments: ExportAttachment[];
  sources: ExportSource[];
};
export type ExportConversation = {
  id: string;
  title: string;
  createdAt: string;
  messages: ExportMessage[];
};
export type ConversationArchive = {
  format: "capri-conversations";
  version: 1;
  exportedAt: string;
  conversations: ExportConversation[];
};

type PageResponse<T> = { data: T[] | null; error: unknown };

/** Read every page or fail; callers must not use partial results as a successful export. */
export async function fetchAllPages<T>(
  loadPage: (from: number, to: number) => PromiseLike<PageResponse<T>>,
  pageSize = CONVERSATION_EXPORT_PAGE_SIZE,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await loadPage(from, from + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data))
      throw new Error("No se pudieron leer todos los datos de exportación.");
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

function asPart(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textContent(parts: Json): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .flatMap((value) => {
      const part = asPart(value);
      return part?.["type"] === "text" &&
        typeof part["text"] === "string" &&
        part["text"].length > 0
        ? [sanitizeEmbeddedUrls(part["text"])]
        : [];
    })
    .join("\n\n");
}

const explicitCodeLabel =
  /^(?:(?:activation|auth|backup|confirm|confirmation|email|hotp|login|mfa|mobile|otp|phone|recovery|security|sms|text|totp|twofactor|2fa|verification|verify)(?:onetime|verification|confirmation|activation|recovery|backup|security)?(?:code|otp|pin|passcode|password)|(?:code|otp|pin|passcode|password)(?:activation|auth|backup|confirm|confirmation|email|hotp|login|mfa|mobile|otp|phone|recovery|security|sms|text|totp|twofactor|2fa|verification|verify))$/;

function isExplicitCodeParameter(normalized: string): boolean {
  return explicitCodeLabel.test(normalized) || /^(?:hotp|totp)$/.test(normalized);
}

const sensitiveCredentialParameter =
  /^(?:(?:access|refresh|auth|oauth|id|session|client|user|api|authorization|verify|verification|security|email|sms|phone|mobile|oob|csrf|xsrf|recovery)?token|token(?:hash|id|key)|(?:client|consumer|oauth|app|shared|signing|api|session)?secret(?:key)?|(?:api|client|user|login|oauth)?credentials?|(?:oauth|rsa|ecdsa|hmac)?signature|authorization|proxyauthorization|(?:new|old|current|user|login|auth|account)?passwd|passphrase)$/;

function isSensitiveUrlParameter(name: string): boolean {
  // Normalize separators first so OAuth/auth aliases and casing variants share the same rules.
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!normalized) return false;

  return (
    sensitiveCredentialParameter.test(normalized) ||
    /^(?:(?:new|old|current|user|login|auth|account)?password|password(?:hash|confirm|confirmation|reset))$/.test(
      normalized,
    ) ||
    isExplicitCodeParameter(normalized) ||
    /^(?:verification|mfa|otp)code$/.test(normalized) ||
    /^(?:(?:auth|login|mfa|verify|verification)?otp|passcode|(?:(?:auth|login|mfa|verify|verification)?onetime(?:code|passcode|password|pin)))$/.test(
      normalized,
    ) ||
    /^(?:auth|oauth|bearer|jwt)$/.test(normalized) ||
    /^(?:(?:oauth|auth|authorization)?code(?:verifier|challenge)?|(?:oauth|auth)state|oobcode)$/.test(
      normalized,
    ) ||
    /^(?:key|sig|apikey|accesskey|privatekey|clientkey|signingkey)$/.test(normalized) ||
    /^(?:expires?|expiry|expiration)(?:at|time)?$/.test(normalized) ||
    /^session(?:id|key|state)?$/.test(normalized) ||
    /^x(?:amz|goog)/.test(normalized)
  );
}

function isSensitiveCredentialName(normalized: string): boolean {
  return (
    sensitiveCredentialParameter.test(normalized) ||
    /^(?:(?:new|old|current|user|login|auth|account)?password|password(?:hash|confirm|confirmation|reset))$/.test(
      normalized,
    ) ||
    /^(?:key|sig|apikey|accesskey|privatekey|clientkey|signingkey)$/.test(normalized)
  );
}

function hasSensitiveParameters(search: string): boolean {
  const parameters = new URLSearchParams(search.replace(/^#\??/, ""));
  return [...parameters.keys()].some(isSensitiveUrlParameter);
}
/**
 * Reject labeled credentials and common authentication action routes. Opaque, unlabeled path
 * segments are intentionally not guessed at: their meaning cannot be classified reliably.
 */
function hasSensitivePath(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  const normalized = segments.map((segment) => segment.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const sensitiveLabels = new Set([
    "token",
    "accesstoken",
    "refreshtoken",
    "authtoken",
    "oauthtoken",
    "tokenhash",
    "secret",
    "clientsecret",
    "credential",
    "password",
    "passwd",
    "otp",
    "authotp",
    "loginotp",
    "mfaotp",
    "verifyotp",
    "verificationcode",
    "mfacode",
    "otpcode",
    "passcode",
    "onetimecode",
    "onetimepasscode",
    "onetimepassword",
    "onetimepin",
    "authcode",
    "oauthcode",
    "authorizationcode",
    "codeverifier",
    "codechallenge",
    "oobcode",
    "key",
    "apikey",
    "accesskey",
    "privatekey",
    "clientkey",
    "signature",
    "oauthsignature",
    "sig",
    "session",
    "sessionid",
    "sessionkey",
    "sessionstate",
  ]);
  for (let index = 0; index < normalized.length - 1; index += 1) {
    const label = normalized[index] ?? "";
    const isSessionCreationRoute = label === "session" && normalized[index + 1] === "new";
    if (
      (sensitiveLabels.has(label) && !isSessionCreationRoute) ||
      isSensitiveCredentialName(label) ||
      isExplicitCodeParameter(label)
    )
      return true;
  }
  const hasLabeledVerifyRoute = normalized.some((segment, index) => {
    if (segment !== "verify" || index === normalized.length - 1 || normalized[index + 1] === "help")
      return false;
    const prefix = normalized.slice(0, index);
    return (
      prefix.length === 0 ||
      (prefix[0] === "api" && prefix.slice(1).every((part) => /^v?\d+$/.test(part)))
    );
  });
  if (hasLabeledVerifyRoute) return true;
  if (
    segments.some((segment) => {
      const assignment = /^([^=:]+)[=:].+/.exec(segment);
      return assignment ? isSensitiveUrlParameter(assignment[1] ?? "") : false;
    })
  )
    return true;
  const credentialRoutes = [
    ["resetpassword"],
    ["passwordreset"],
    ["magiclink"],
    ["verifyemail"],
    ["email", "verify"],
    ["email", "confirm"],
    ["auth", "verify"],
    ["auth", "confirm"],
    ["auth", "magiclink"],
    ["auth", "resetpassword"],
    ["oauth", "callback"],
    ["invite"],
    ["invitation"],
  ];
  return credentialRoutes.some((route) => {
    for (let start = 0; start + route.length < normalized.length; start += 1) {
      if (route.every((segment, index) => normalized[start + index] === segment)) return true;
    }
    return false;
  });
}
/** Keep ordinary http(s) sources, but reject temporary/signed links and recognizable credentials. */
export function safeSourceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
    return null;

  let path = url.pathname;
  for (let layer = 0; layer < 3; layer += 1) {
    try {
      const decodedPath = decodeURIComponent(path);
      if (decodedPath === path) break;
      path = decodedPath;
    } catch {
      // A malformed encoded path is still checked in its original form below.
      break;
    }
  }
  if (/\/storage\/v1\/(?:object|render\/image)\/sign\//i.test(path) || hasSensitivePath(path))
    return null;
  if (hasSensitiveParameters(url.search) || hasSensitiveParameters(url.hash)) return null;
  return url.href;
}

function splitTrailingUrlPunctuation(candidate: string): { url: string; suffix: string } {
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1] ?? "";
    if (".,!?;:".includes(last)) {
      end -= 1;
      continue;
    }
    const opening = last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : null;
    if (opening) {
      const prefix = candidate.slice(0, end);
      if (prefix.split(last).length > prefix.split(opening).length) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: candidate.slice(0, end), suffix: candidate.slice(end) };
}

function sanitizeEmbeddedUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"'`]+/gi, (candidate) => {
    const { url, suffix } = splitTrailingUrlPunctuation(candidate);
    if (!url || safeSourceUrl(url)) return candidate;
    return `[URL omitida]${suffix}`;
  });
}

function messageParts(parts: Json): Pick<ExportMessage, "content" | "attachments" | "sources"> {
  const content = textContent(parts);
  const attachments: ExportAttachment[] = [];
  const sources: ExportSource[] = [];

  if (Array.isArray(parts)) {
    for (const value of parts) {
      const part = asPart(value);
      if (!part) continue;
      if (part["type"] === "file") {
        attachments.push({
          name:
            typeof part["filename"] === "string" && part["filename"].trim()
              ? part["filename"]
              : "Archivo sin nombre",
          mimeType:
            typeof part["mediaType"] === "string" && part["mediaType"].trim()
              ? part["mediaType"]
              : "application/octet-stream",
        });
      }
      if (part["type"] === "source-url") {
        const url = safeSourceUrl(part["url"]);
        if (url) {
          sources.push({ title: typeof part["title"] === "string" ? part["title"] : null, url });
        }
      }
    }
  }

  return { content, attachments, sources };
}

export function buildConversationArchive(
  threads: readonly ConversationExportThread[],
  messages: readonly ConversationExportMessage[],
  exportedAt = new Date().toISOString(),
): ConversationArchive {
  const ownedThreadIds = new Set(threads.map((thread) => thread.id));
  const messagesByThread = new Map<string, ExportMessage[]>();

  for (const message of messages) {
    if (!ownedThreadIds.has(message.thread_id)) continue;
    const threadMessages = messagesByThread.get(message.thread_id) ?? [];
    threadMessages.push({
      id: message.message_id,
      createdAt: message.created_at,
      role: message.role,
      ...messageParts(message.parts),
    });
    messagesByThread.set(message.thread_id, threadMessages);
  }

  return {
    format: "capri-conversations",
    version: 1,
    exportedAt,
    conversations: threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      createdAt: thread.created_at,
      messages: messagesByThread.get(thread.id) ?? [],
    })),
  };
}

/** Fetch only the signed-in user's visible rows; RLS remains enforced by Supabase. */
export async function loadConversationArchive(
  client: SupabaseClient<Database>,
  exportedAt = new Date().toISOString(),
): Promise<ConversationArchive> {
  const { data: auth, error: authError } = await client.auth.getUser();
  if (authError) throw authError;
  const userId = auth.user?.id;
  if (!userId) throw new Error("Inicia sesión para exportar tus conversaciones.");

  const [threads, messages] = await Promise.all([
    fetchAllPages<ConversationExportThread>((from, to) =>
      client
        .from("threads")
        .select("id,title,created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllPages<ConversationExportMessage>((from, to) =>
      client
        .from("messages")
        .select("id,message_id,thread_id,role,parts,created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  return buildConversationArchive(threads, messages, exportedAt);
}
