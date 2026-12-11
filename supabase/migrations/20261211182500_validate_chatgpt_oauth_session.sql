BEGIN;

CREATE OR REPLACE FUNCTION public.has_active_chatgpt_oauth_session()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  token jsonb := auth.jwt();
  token_session_id uuid;
  token_client_id uuid;
BEGIN
  token_session_id := (token ->> 'session_id')::uuid;
  token_client_id := (token ->> 'client_id')::uuid;

  RETURN EXISTS (
    SELECT 1
      FROM auth.sessions AS session
      JOIN auth.oauth_consents AS consent
        ON consent.user_id = session.user_id
       AND consent.client_id = session.oauth_client_id
     WHERE session.id = token_session_id
       AND session.user_id = auth.uid()
       AND session.oauth_client_id = token_client_id
       AND consent.revoked_at IS NULL
  );
EXCEPTION
  WHEN invalid_text_representation THEN RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.has_active_chatgpt_oauth_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_chatgpt_oauth_session() TO authenticated;

COMMIT;
