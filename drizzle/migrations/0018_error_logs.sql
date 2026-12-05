-- Error logging without storing sensitive data: one row per error event, kept
-- in Supabase so errors survive Vercel's ~1h Hobby log retention. Server
-- errors (user_id NULL, no request context) and browser errors (user_id set)
-- share the table. Nothing sensitive is stored: the writers redact keys and
-- tokens and never log message text, request bodies or file contents.
CREATE TABLE IF NOT EXISTS public.error_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid,
  source text NOT NULL CHECK (source IN ('server', 'client')),
  area text NOT NULL,
  message text NOT NULL,
  stack text,
  route text
);
GRANT SELECT, INSERT, DELETE ON public.error_logs TO authenticated;
GRANT ALL ON public.error_logs TO service_role;
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own error_logs select" ON public.error_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "own error_logs insert" ON public.error_logs FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own error_logs delete" ON public.error_logs FOR DELETE USING (auth.uid() = user_id);
CREATE INDEX IF NOT EXISTS error_logs_created_at_idx ON public.error_logs (created_at DESC);
