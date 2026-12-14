-- Replace only the pending plan of the chosen month, with a recoverable archive.
CREATE OR REPLACE FUNCTION public.replace_sat_monthly_plan(p_month date, p_archive jsonb, p_insert jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
SET lock_timeout = '3s'
AS $function$
DECLARE
  v_end date;
  v_archived integer;
  v_inserted integer;
  v_eligible integer;
BEGIN
  IF p_month IS NULL OR extract(day from p_month) <> 1
     OR jsonb_typeof(p_archive) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_insert) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_insert) = 0
     OR jsonb_array_length(p_insert) > 1000 OR jsonb_array_length(p_archive) > 1000 THEN
    RAISE EXCEPTION 'El archivo o el mes no son válidos. No se cambió el plan.';
  END IF;
  v_end := (p_month + interval '1 month')::date;
  IF EXISTS (
    SELECT 1 FROM jsonb_populate_recordset(NULL::public.sat_activities,p_insert) x
    WHERE x.activity_date IS NULL OR x.activity_date < p_month OR x.activity_date >= v_end
       OR coalesce(x.id,'') = '' OR coalesce(x.topic,'') = '' OR x.status IS DISTINCT FROM 'PROGRAMADA'
       OR x.men IS NOT NULL OR x.women IS NOT NULL OR x.total_participants IS NOT NULL
       OR x.payload IS NULL OR (x.payload->>'id') IS DISTINCT FROM x.id
       OR (x.payload->>'date') IS DISTINCT FROM x.activity_date::text
       OR x.payload->>'isArchived' = 'true'
       OR x.payload->'report' NOT IN ('null'::jsonb,'{}'::jsonb)
  ) THEN RAISE EXCEPTION 'El archivo contiene registros inválidos o de otro mes. No se cambió el plan.'; END IF;

  -- Hold a single transaction across archive and insert; no partial replacements.
  LOCK TABLE public.sat_activities IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.sat_activity_reports, public.sat_transport_drafts IN SHARE MODE;
  SELECT count(*) INTO v_eligible FROM public.sat_activities a
  WHERE a.activity_date >= p_month AND a.activity_date < v_end
    AND a.status IN ('PROGRAMADA','REPROGRAMADA')
    AND coalesce(a.payload->>'isArchived','false') <> 'true'
    AND a.men IS NULL AND a.women IS NULL AND a.total_participants IS NULL
    AND coalesce(btrim(a.summary),'') = ''
    AND (a.payload->'report' IS NULL OR a.payload->'report' IN ('null'::jsonb,'{}'::jsonb))
    AND NOT EXISTS (SELECT 1 FROM public.sat_activity_reports r WHERE r.activity_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM public.sat_transport_drafts t WHERE t.activity_id=a.id);
  IF v_eligible <> jsonb_array_length(p_archive) THEN
    RAISE EXCEPTION 'El plan cambió desde la revisión. Volvé a cargar el archivo; no se cambió el plan.';
  END IF;

  UPDATE public.sat_activities a SET
    updated_at=statement_timestamp(),
    payload=a.payload || jsonb_build_object('isArchived',true,'archivedAt',statement_timestamp(),'updatedAt',statement_timestamp())
  FROM jsonb_to_recordset(p_archive) AS prev(id text, updated_at timestamptz)
  WHERE a.id=prev.id AND a.updated_at=prev.updated_at
    AND a.activity_date >= p_month AND a.activity_date < v_end
    AND a.status IN ('PROGRAMADA','REPROGRAMADA')
    AND coalesce(a.payload->>'isArchived','false') <> 'true'
    AND a.men IS NULL AND a.women IS NULL AND a.total_participants IS NULL
    AND coalesce(btrim(a.summary),'') = ''
    AND (a.payload->'report' IS NULL OR a.payload->'report' IN ('null'::jsonb,'{}'::jsonb))
    AND NOT EXISTS (SELECT 1 FROM public.sat_activity_reports r WHERE r.activity_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM public.sat_transport_drafts t WHERE t.activity_id=a.id);
  GET DIAGNOSTICS v_archived = ROW_COUNT;
  IF v_archived <> v_eligible THEN RAISE EXCEPTION 'El plan cambió desde la revisión. No se cambió el plan.'; END IF;

  INSERT INTO public.sat_activities (
    id,delegation_id,topic,activity_type,activity_date,activity_time,municipality,location,responsible,
    institution,modality,training_provider,ddt_facilitator,projected_participants,status,men,women,
    total_participants,summary,observations,cancellation_reason,reschedule_reason,original_date,created_at,updated_at,payload
  )
  SELECT id,delegation_id,topic,activity_type,activity_date,activity_time,municipality,location,responsible,
    institution,modality,training_provider,ddt_facilitator,projected_participants,status,men,women,
    total_participants,summary,observations,cancellation_reason,reschedule_reason,original_date,created_at,updated_at,payload
  FROM jsonb_populate_recordset(NULL::public.sat_activities,p_insert);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN jsonb_build_object('archived',v_archived,'imported',v_inserted);
END;
$function$;
REVOKE ALL ON FUNCTION public.replace_sat_monthly_plan(date,jsonb,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_sat_monthly_plan(date,jsonb,jsonb) TO authenticated;

-- An open tab from an older version still sends complete snapshots on edits.
-- Do not let those snapshots bring archived rows back into the active month.
CREATE OR REPLACE FUNCTION public.sat_keep_activity_archived()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF current_user = 'authenticated' AND OLD.payload->>'isArchived' = 'true'
     AND coalesce(NEW.payload->>'isArchived','false') <> 'true' THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.sat_keep_activity_archived() FROM PUBLIC, anon;
CREATE OR REPLACE TRIGGER sat_keep_activity_archived
BEFORE UPDATE ON public.sat_activities FOR EACH ROW
EXECUTE FUNCTION public.sat_keep_activity_archived();
