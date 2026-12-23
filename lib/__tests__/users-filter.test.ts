import { filterUsers } from '@/lib/users-filter'

const users = [
  { id: '1', full_name: 'José Álvarez', email: 'jose@arx.test', phone: '(704) 555-0101', role: 'sales_rep', team_id: 't1', custom_role_id: null },
  { id: '2', full_name: 'Amelia Duren', email: 'AD@arx.test', phone: '+17045550102', role: 'admin', team_id: 't2', custom_role_id: 'c1' },
  { id: '3', full_name: null, email: 'blank@arx.test', phone: null, role: 'sales_rep', team_id: null, custom_role_id: null },
]
const ids = (f: Partial<{ role: string; team: string; query: string }>) => filterUsers(users, { role: '', team: '', query: '', ...f }).map((u) => u.id)

describe('filterUsers', () => {
  it('returns everyone, in order, when nothing is set', () => {
    expect(ids({})).toEqual(['1', '2', '3'])
    expect(ids({ query: '   ' })).toEqual(['1', '2', '3'])
  })

  it('ignores case and accents, both ways', () => {
    expect(ids({ query: 'jose alvarez' })).toEqual(['1'])
    expect(ids({ query: 'ÁMELIA' })).toEqual(['2'])
    expect(ids({ query: 'ad@ARX' })).toEqual(['2'])
  })

  it('matches phone digits however they are punctuated', () => {
    expect(ids({ query: '704-555-0101' })).toEqual(['1'])
    expect(ids({ query: '7045550102' })).toEqual(['2'])
    expect(ids({ query: '1 (704) 555 0101' })).toEqual(['1'])
    expect(ids({ query: '0102' })).toEqual(['2'])
  })

  it('combines with the Role and Team filters', () => {
    expect(ids({ query: 'arx', role: 'sales_rep' })).toEqual(['1', '3'])
    expect(ids({ query: 'arx', role: 'sales_rep', team: 't1' })).toEqual(['1'])
    expect(ids({ query: 'amelia', role: 'custom:c1' })).toEqual(['2'])
    expect(ids({ query: 'amelia', role: 'sales_rep' })).toEqual([])
  })

  it('returns nothing for no match', () => {
    expect(ids({ query: 'zzzz' })).toEqual([])
  })
})
