-- Per-user usage limits: one counter row per user per day, incremented atomically
-- so the daily chat cap (100 messages) holds under concurrent turns. The
-- web_searches column is reserved for per-plan search limits; the chat flow
-- only increments chat_messages for now.
CREATE TABLE IF NOT EXISTS public.usage_daily (
  user_id uuid NOT NULL DEFAULT auth.uid(),
  day date NOT NULL,
  chat_messages int NOT NULL DEFAULT 0 CHECK (chat_messages >= 0),
  web_searches int NOT NULL DEFAULT 0 CHECK (web_searches >= 0),
  PRIMARY KEY (user_id, day)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.usage_daily TO authenticated;
GRANT ALL ON public.usage_daily TO service_role;
ALTER TABLE public.usage_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own usage_daily select" ON public.usage_daily FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "own usage_daily insert" ON public.usage_daily FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own usage_daily update" ON public.usage_daily FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "own usage_daily delete" ON public.usage_daily FOR DELETE USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.increment_usage_daily(p_day date, p_chat_messages int DEFAULT 0, p_web_searches int DEFAULT 0)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
AS $$
  INSERT INTO public.usage_daily (user_id, day, chat_messages, web_searches)
  VALUES (auth.uid(), p_day, p_chat_messages, p_web_searches)
  ON CONFLICT (user_id, day)
  DO UPDATE SET
    chat_messages = public.usage_daily.chat_messages + EXCLUDED.chat_messages,
    web_searches = public.usage_daily.web_searches + EXCLUDED.web_searches;
$$;
