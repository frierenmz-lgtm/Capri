import type { UserClient } from "./auth-request.server";
import {
  MAX_CHAT_MESSAGES_PER_DAY,
  MAX_CHAT_MESSAGES_PER_MINUTE,
  burstLimitMessage,
  dailyLimitMessage,
  isBurstLimitReached,
  isDailyLimitReached,
  usageDayKey,
} from "./usage-limits";

export class ChatUsageLimitError extends Error {
  constructor(
    message: string,
    readonly status = 429,
  ) {
    super(message);
    this.name = "ChatUsageLimitError";
  }
}

/**
 * Checks the per-user chat limits before the model is called: today's counter
 * from `usage_daily` and the last minute's user messages from `messages`.
 * Throws ChatUsageLimitError (429) when either cap is hit. A read failure
 * fails open (the turn proceeds) so a Supabase hiccup does not block chat;
 * the failure is logged and the counter still records the turn below.
 */
export async function checkChatUsage(supabase: UserClient, userId: string): Promise<void> {
  const day = usageDayKey();
  try {
    const { data, error } = await supabase
      .from("usage_daily")
      .select("chat_messages")
      .eq("user_id", userId)
      .eq("day", day)
      .maybeSingle();
    if (error) throw error;
    if (isDailyLimitReached(data?.chat_messages ?? 0, MAX_CHAT_MESSAGES_PER_DAY)) {
      throw new ChatUsageLimitError(dailyLimitMessage(MAX_CHAT_MESSAGES_PER_DAY));
    }
  } catch (e) {
    if (e instanceof ChatUsageLimitError) throw e;
    console.error("check daily usage", e);
  }

  try {
    const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    const { count, error } = await supabase
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("role", "user")
      .gte("created_at", oneMinuteAgo);
    if (error) throw error;
    if (isBurstLimitReached(count ?? 0, MAX_CHAT_MESSAGES_PER_MINUTE)) {
      throw new ChatUsageLimitError(burstLimitMessage());
    }
  } catch (e) {
    if (e instanceof ChatUsageLimitError) throw e;
    console.error("check burst usage", e);
  }
}

/**
 * Records one accepted user turn in `usage_daily` (atomic increment via RPC).
 * Called after the user message is saved. A failure only logs: the turn was
 * already accepted, so a counter error must not fail it.
 */
export async function recordChatUsage(supabase: UserClient): Promise<void> {
  const { error } = await supabase.rpc("increment_usage_daily", {
    p_day: usageDayKey(),
    p_chat_messages: 1,
    p_web_searches: 0,
  });
  if (error) console.error("record chat usage", error);
}
