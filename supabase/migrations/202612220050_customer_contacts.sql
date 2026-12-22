-- Builders view (2026-12-22): several contacts per customer (a builder's supers per community, purchasing, AP).
-- NOT APPLIED. Additive and nullable: NULL = none saved, and every screen shows the customer's own name / phone / email as the one
-- contact (lib/builders.ts builderContactsOf). The code reads the column tolerantly, so deploy order does not matter.
-- Shape (validated by lib/builders.ts parseBuilderContacts, which ignores anything else):
--   [{ "name": text, "role": text|null, "development": text|null, "phone": text|null, "email": text|null }, ...]  (at most 50)
-- No writer is built yet. customers already carries its own RLS; no policy change.
alter table public.customers add column if not exists contacts jsonb null;

alter table public.customers drop constraint if exists customers_contacts_is_array;
alter table public.customers
  add constraint customers_contacts_is_array check (contacts is null or (jsonb_typeof(contacts) = 'array' and jsonb_array_length(contacts) <= 50)) not valid;

comment on column public.customers.contacts is 'Extra contacts for this customer (builders: supers per community, purchasing, AP). NULL = none; the customer row''s own phone/email is the main contact.';
