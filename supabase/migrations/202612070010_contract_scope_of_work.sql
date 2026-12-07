-- The quote's scope of work, carried onto the agreement made from it (Nathan, 2026-12-07). The rep may trim it in the
-- Send Agreement screen; what is saved here is what the customer signs: it prints on the contract PDF ("Scope of Work"
-- pages) and shows on the signing screen. Installation and repair agreements only; contingency agreements store null.
--
-- Additive and nullable. No backfill: contracts made before this keep no scope (their signed PDFs are never re-rendered).
-- NOT applied. Apply BEFORE the code: until it is applied the create route refuses (503) an agreement that carries a
-- scope rather than send it without one; agreements with no scope send as before.
alter table public.order_form_contracts
  add column if not exists scope_of_work text;

-- Same cap as the app (CONTRACT_SCOPE_OF_WORK_MAX in lib/contracts/terms.ts). No existing row has a value, so the check
-- validates instantly.
alter table public.order_form_contracts
  drop constraint if exists order_form_contracts_scope_of_work_len;
alter table public.order_form_contracts
  add constraint order_form_contracts_scope_of_work_len check (scope_of_work is null or char_length(scope_of_work) <= 20000);

-- A contract is created already sent (status pending_customer), so its scope is part of what was sent and then signed:
-- it never changes after the insert. A different scope means voiding the agreement and sending a new one.
create or replace function public.order_form_contracts_scope_frozen()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.scope_of_work is distinct from old.scope_of_work then
    raise exception 'an agreement''s scope of work cannot be changed after it is sent; void it and send a new agreement'
      using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists order_form_contracts_scope_frozen on public.order_form_contracts;
create trigger order_form_contracts_scope_frozen before update of scope_of_work on public.order_form_contracts
  for each row execute function public.order_form_contracts_scope_frozen();
