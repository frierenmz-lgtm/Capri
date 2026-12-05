-- Per-user usage limits, extended: study quiz generations and voice actions
-- (speech + transcribe) get their own daily counters in `usage_daily`, so one
-- account cannot burn the shared Groq quota through /api/study, /api/speech
-- or /api/transcribe (the 100/day chat cap does not cover them). The RPC
-- gains two parameters with defaults; the old 3-parameter signature is
-- dropped first so calls stay unambiguous.
ALTER TABLE public.usage_daily ADD COLUMN IF NOT EXISTS study_generations int NOT NULL DEFAULT 0 CHECK (study_generations >= 0);
ALTER TABLE public.usage_daily ADD COLUMN IF NOT EXISTS voice_actions int NOT NULL DEFAULT 0 CHECK (voice_actions >= 0);

DROP FUNCTION IF EXISTS public.increment_usage_daily(date, int, int);
CREATE OR REPLACE FUNCTION public.increment_usage_daily(p_day date, p_chat_messages int DEFAULT 0, p_web_searches int DEFAULT 0, p_study_generations int DEFAULT 0, p_voice_actions int DEFAULT 0)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
AS $$
  INSERT INTO public.usage_daily (user_id, day, chat_messages, web_searches, study_generations, voice_actions)
  VALUES (auth.uid(), p_day, p_chat_messages, p_web_searches, p_study_generations, p_voice_actions)
  ON CONFLICT (user_id, day)
  DO UPDATE SET
    chat_messages = public.usage_daily.chat_messages + EXCLUDED.chat_messages,
    web_searches = public.usage_daily.web_searches + EXCLUDED.web_searches,
    study_generations = public.usage_daily.study_generations + EXCLUDED.study_generations,
    voice_actions = public.usage_daily.voice_actions + EXCLUDED.voice_actions;
$$;
