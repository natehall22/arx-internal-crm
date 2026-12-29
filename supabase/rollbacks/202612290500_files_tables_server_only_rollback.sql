-- Undo 202612290500_files_tables_server_only.sql: the seven member policies exactly as they were (production baseline). Safe to run twice.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Users can view documents in their org" ON public.documents;
CREATE POLICY "Users can view documents in their org" ON public.documents FOR SELECT USING ((org_id = public.get_user_org_id(auth.uid())));
DROP POLICY IF EXISTS "Users can insert documents in their org" ON public.documents;
CREATE POLICY "Users can insert documents in their org" ON public.documents FOR INSERT WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));
DROP POLICY IF EXISTS "Users can update documents in their org" ON public.documents;
CREATE POLICY "Users can update documents in their org" ON public.documents FOR UPDATE USING ((org_id = public.get_user_org_id(auth.uid()))) WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));

DROP POLICY IF EXISTS "Users can insert photos in their org" ON public.photos;
CREATE POLICY "Users can insert photos in their org" ON public.photos FOR INSERT WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));
DROP POLICY IF EXISTS "Users can update photos in their org" ON public.photos;
CREATE POLICY "Users can update photos in their org" ON public.photos FOR UPDATE USING ((org_id = public.get_user_org_id(auth.uid()))) WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));

DROP POLICY IF EXISTS "Users can insert cost attachments in their org" ON public.cost_attachments;
CREATE POLICY "Users can insert cost attachments in their org" ON public.cost_attachments FOR INSERT WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));
DROP POLICY IF EXISTS "Users can update cost attachments in their org" ON public.cost_attachments;
CREATE POLICY "Users can update cost attachments in their org" ON public.cost_attachments FOR UPDATE USING ((org_id = public.get_user_org_id(auth.uid()))) WITH CHECK ((org_id = public.get_user_org_id(auth.uid())));

COMMIT;
