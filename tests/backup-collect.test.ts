import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'
import { BACKUP_TABLES, collectBackup } from '../lib/backup-collect.ts'

const user = 'household'
function mockClient(page: (offset: number) => Response) {
  return createClient('https://example.invalid', 'mock', {
    global: { fetch: async input => {
      const url = new URL(String(input))
      const table = url.pathname.split('/').pop()!
      const key = table.endsWith('_settings') ? 'user_id' : 'id'
      assert.equal(url.searchParams.get('order'), key + '.asc')
      assert.equal(url.searchParams.get('user_id'), 'eq.' + user)
      assert.equal(url.searchParams.get('limit'), '500')
      if (table.endsWith('_settings')) return result([{ user_id: user }], 1)
      return table === 'transactions' ? page(Number(url.searchParams.get('offset'))) : result([], 0)
    } },
  })
}
function result(rows: unknown[], total: number) {
  return Response.json(rows, { headers: { 'Content-Range': '*/' + total } })
}
const row = (i: number) => ({ user_id: user, id: String(i), memo: '거래' })

test('서버 페이지 제한이 더 작아도 16개 테이블과 마지막 거래까지 수집한다', async () => {
  const offsets: number[] = []
  const backup = await collectBackup(mockClient(offset => {
    offsets.push(offset)
    return result(Array.from({ length: Math.min(300, 1001 - offset) }, (_, i) => row(offset+i)), 1001)
  }), user)
  assert.deepEqual(offsets, [0, 300, 600, 900])
  assert.deepEqual(Object.keys(backup.tables), BACKUP_TABLES)
  assert.equal(backup.tables.transactions.length, 1001)
  assert.deepEqual(backup.tables.transactions.at(-1), row(1000))
})

test('건수 누락, 변경, 조기 종료, 중복, 타 가구, 복원 한도 초과 시 백업을 중단한다', async () => {
  for (const response of [
    Response.json([]), result([row(1)], 3), result([], 2), result([row(0)], 2),
    result([{ id: '1', user_id: 'other' }], 2), result([row(1)], 10001),
  ]) {
    await assert.rejects(collectBackup(mockClient(offset => offset ? response : result([row(0)], 2)), user),
      /transactions/)
  }
})
