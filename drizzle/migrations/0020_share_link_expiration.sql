ALTER TABLE public.threads
  ADD COLUMN IF NOT EXISTS share_expires_at timestamptz;

CREATE OR REPLACE FUNCTION public.get_shared_thread(p_share_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'title', t.title,
    'updated_at', t.updated_at,
    'share_expires_at', t.share_expires_at,
    'messages', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('id', m.message_id, 'role', m.role, 'parts', m.parts)
        ORDER BY m.created_at
      )
      FROM public.messages m
      WHERE m.thread_id = t.id AND m.user_id = t.user_id
    ), '[]'::jsonb)
  )
  FROM public.threads t
  WHERE p_share_id IS NOT NULL
    AND t.share_id = p_share_id
    AND (t.share_expires_at IS NULL OR t.share_expires_at > now())
$$;

REVOKE ALL ON FUNCTION public.get_shared_thread(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shared_thread(uuid) TO anon, authenticated, service_role;
