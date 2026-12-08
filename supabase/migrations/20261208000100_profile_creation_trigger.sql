-- Records the profile creation trigger already installed in the Supabase project.
-- The trigger guard avoids creating a duplicate when this migration is reconciled
-- against a database where the trigger already exists.

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  clean_name text;
begin
  clean_name := nullif(
    btrim(
      left(
        btrim(regexp_replace(coalesce(new.raw_user_meta_data ->> 'display_name', ''), '[[:cntrl:]]', '', 'g')),
        40
      )
    ),
    ''
  );

  insert into public.profiles (id, display_name)
  values (new.id, clean_name)
  on conflict (id) do nothing;

  return new;
end;
$function$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'auth.users'::regclass
      AND tgname = 'on_auth_user_created_profile'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER on_auth_user_created_profile
      AFTER INSERT ON auth.users
      FOR EACH ROW
      EXECUTE FUNCTION public.handle_new_user();
  END IF;
END;
$$;
