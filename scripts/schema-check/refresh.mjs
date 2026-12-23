#!/usr/bin/env node
// Rewrites scripts/schema-check/snapshot.json from the live database (READ-ONLY: it runs snapshot.sql and nothing else).
//   SUPABASE_ACCESS_TOKEN=... node scripts/schema-check/refresh.mjs
//   node scripts/schema-check/refresh.mjs result.json     (the SQL result saved from the dashboard or the Supabase MCP)
// Run it after applying a migration, and commit the diff.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PROJECT = 'anzqkklwcgaoeunzpqjh'

let rows
if (process.argv[2]) rows = JSON.parse(readFileSync(process.argv[2], 'utf8'))
else {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('Set SUPABASE_ACCESS_TOKEN, or pass a saved result file')
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: readFileSync(join(here, 'snapshot.sql'), 'utf8') }),
  })
  if (!res.ok) throw new Error(`Supabase answered ${res.status}: ${await res.text()}`)
  rows = await res.json()
}
const schema = Array.isArray(rows) ? rows[0].schema : (rows.schema ?? rows)
if (!schema?.tables || !schema?.fks) throw new Error('Not a schema result')

// One table / key per line, so a refresh diffs readably.
const line = (v) => JSON.stringify(v)
const object = (o) => `{\n${Object.keys(o).sort().map((k) => `${line(k)}:${line(o[k])}`).join(',\n')}\n}`
const array = (a) => `[\n${(a ?? []).map(line).join(',\n')}\n]`
writeFileSync(
  join(here, 'snapshot.json'),
  `{\n"tables":${object(schema.tables)},\n"views":${line(schema.views ?? [])},\n"pks":${object(schema.pks ?? {})},\n"fks":${array(schema.fks)},\n"computed":${array(schema.computed)}\n}\n`
)
console.log(`snapshot.json: ${Object.keys(schema.tables).length} tables, ${schema.fks.length} foreign keys`)
