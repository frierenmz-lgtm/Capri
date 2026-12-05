-- Complete the own-* policy set for user_settings (select/insert/update
-- existed since 0001; the delete policy was missing).
CREATE POLICY "own settings delete" ON public.user_settings FOR DELETE TO authenticated USING (auth.uid() = user_id);
