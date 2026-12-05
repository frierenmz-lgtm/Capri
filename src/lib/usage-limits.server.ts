import type { UserClient } from "./auth-request.server";
import {
  MAX_CHAT_MESSAGES_PER_DAY,
  MAX_CHAT_MESSAGES_PER_MINUTE,
  MAX_STUDY_GENERATIONS_PER_DAY,
  MAX_VOICE_ACTIONS_PER_DAY,
  burstLimitMessage,
  dailyLimitMessage,
  isBurstLimitReached,
  isDailyLimitReached,
  studyLimitMessage,
  usageDayKey,
  voiceLimitMessage,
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

/**
 * Checks the per-user daily cap for study quiz generations before the model
 * is called. Throws ChatUsageLimitError (429) when the cap is hit. A read
 * failure fails open, like the chat check.
 */
export async function checkStudyUsage(supabase: UserClient, userId: string): Promise<void> {
  try {
    const { data, error } = await supabase
      .from("usage_daily")
      .select("study_generations")
      .eq("user_id", userId)
      .eq("day", usageDayKey())
      .maybeSingle();
    if (error) throw error;
    if (
      isDailyLimitReached(data?.study_generations ?? 0, MAX_STUDY_GENERATIONS_PER_DAY)
    ) {
      throw new ChatUsageLimitError(studyLimitMessage(MAX_STUDY_GENERATIONS_PER_DAY));
    }
  } catch (e) {
    if (e instanceof ChatUsageLimitError) throw e;
    console.error("check study usage", e);
  }
}

/** Records one generated quiz in `usage_daily`. A failure only logs. */
export async function recordStudyUsage(supabase: UserClient): Promise<void> {
  try {
    const { error } = await supabase.rpc("increment_usage_daily", {
      p_day: usageDayKey(),
      p_study_generations: 1,
    });
    if (error) console.error("record study usage", error);
  } catch (e) {
    console.error("record study usage", e);
  }
}

/**
 * Checks the per-user daily cap for voice actions (speech + transcribe share
 * one counter) before Groq is called. Throws ChatUsageLimitError (429) when
 * the cap is hit. A read failure fails open, like the chat check.
 */
export async function checkVoiceUsage(supabase: UserClient, userId: string): Promise<void> {
  try {
    const { data, error } = await supabase
      .from("usage_daily")
      .select("voice_actions")
      .eq("user_id", userId)
      .eq("day", usageDayKey())
      .maybeSingle();
    if (error) throw error;
    if (isDailyLimitReached(data?.voice_actions ?? 0, MAX_VOICE_ACTIONS_PER_DAY)) {
      throw new ChatUsageLimitError(voiceLimitMessage(MAX_VOICE_ACTIONS_PER_DAY));
    }
  } catch (e) {
    if (e instanceof ChatUsageLimitError) throw e;
    console.error("check voice usage", e);
  }
}

/** Records one voice action in `usage_daily`. A failure only logs. */
export async function recordVoiceUsage(supabase: UserClient): Promise<void> {
  try {
    const { error } = await supabase.rpc("increment_usage_daily", {
      p_day: usageDayKey(),
      p_voice_actions: 1,
    });
    if (error) console.error("record voice usage", error);
  } catch (e) {
    console.error("record voice usage", e);
  }
}
