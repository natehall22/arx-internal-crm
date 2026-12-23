-- Read-only. The schema the code is checked against (scripts/schema-check.mjs). One row, one column `schema`.
select json_build_object(
  'tables', (select json_object_agg(relname, cols) from (
     select c.relname, json_agg(a.attname order by a.attname) cols
     from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m','p','f')
     group by c.relname) t),
  'views', (select json_agg(relname order by relname) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('v','m')),
  'pks', (select json_object_agg(r.relname, (select json_agg(a.attname order by a.attname) from unnest(c.conkey) k(n) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n))
     from pg_constraint c join pg_class r on r.oid = c.conrelid where c.contype = 'p' and c.connamespace = 'public'::regnamespace),
  'fks', (select json_agg(json_build_object('name', c.conname, 'table', r.relname,
        'columns', (select json_agg(a.attname order by k.ord) from unnest(c.conkey) with ordinality k(n, ord) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n),
        'ref', f.relname) order by r.relname, c.conname)
     from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_class f on f.oid = c.confrelid
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace and f.relnamespace = 'public'::regnamespace),
  'computed', (select json_agg(json_build_object('table', t.typname, 'name', p.proname) order by t.typname, p.proname)
     from pg_proc p join pg_type t on t.oid = p.proargtypes[0] join pg_class c on c.oid = t.typrelid
     where p.pronamespace = 'public'::regnamespace and p.pronargs = 1 and t.typnamespace = 'public'::regnamespace and c.relkind in ('r','v','m','p'))
) as schema;
