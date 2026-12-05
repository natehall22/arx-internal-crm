-- One optional photo per plan template / membership package (shown on the settings cards, the customer quote page and the portal).
-- Additive and nullable. The file lives in the existing public bucket `pricebook-item-images` under <org id>/plan-<template id>.<ext>
-- (written by the service client in /api/admin/service-plan-templates/[id]/image); price-book items already have image_url (202609040001).
ALTER TABLE public.service_plan_templates ADD COLUMN IF NOT EXISTS image_url text NULL;
