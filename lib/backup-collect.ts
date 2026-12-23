import type { SupabaseClient } from '@supabase/supabase-js'
import { buildBackupOperations } from './backup-restore.ts'

export const BACKUP_TABLES = [
  'accounts',
  'assets',
  'transactions',
  'balances',
  'monthly_budgets',
  'account_monthly_snapshots',
  'financial_plan_settings',
  'net_worth_items',
  'net_worth_snapshots',
  'portfolio_snapshots',
  'household_settings',
  'household_goals',
  'children',
  'child_accounts',
  'child_gift_deposits',
  'child_account_monthly_snapshots',
] as const

type Client = Pick<SupabaseClient, 'from'>
type Table = typeof BACKUP_TABLES[number]
const PAGE_SIZE = 500

async function readTable(client: Client, table: Table, userId: string) {
  const key = table === 'financial_plan_settings' || table === 'household_settings' ? 'user_id' : 'id'
  const seen = new Set<string>()
  const rows: Record<string, unknown>[] = []
  let expected: number | undefined

  // PostgREST 설정에 따라 요청한 페이지보다 적게 반환될 수 있다.
  do {
    const { data, count } = await client.from(table)
      .select('*', { count: 'exact' }).eq('user_id', userId)
      .order(key).range(rows.length, rows.length + PAGE_SIZE - 1).throwOnError()
    if (count == null || !Number.isSafeInteger(count) || count < 0 || !Array.isArray(data)) {
      throw new Error(`${table} 백업 건수를 확인할 수 없습니다.`)
    }
    expected ??= count
    if (expected > 10_000) throw new Error(`${table} 복원 한도를 초과했습니다.`)
    if (count !== expected || rows.length + data.length > expected || (!data.length && expected > 0)) {
      throw new Error(`${table} 백업 건수가 일치하지 않습니다. 다시 시도해 주세요.`)
    }
    for (const row of data) {
      const id = row[key]
      if (row.user_id !== userId || typeof id !== 'string' || !id || seen.has(id)) {
        throw new Error(`${table} 백업에 중복되거나 잘못된 행이 있습니다.`)
      }
      seen.add(id)
      rows.push(row)
    }
  } while (rows.length < expected)
  return rows
}

export async function collectBackup(client: Client, userId: string) {
  const results = await Promise.all(BACKUP_TABLES.map(table => readTable(client, table, userId)))
  const tables = Object.fromEntries(BACKUP_TABLES.map((table, i) => [table, results[i]]))
  // 복원 한도를 넘은 백업이 기존 정상 파일을 밀어내지 않도록 저장 전에 검증한다.
  buildBackupOperations(tables, userId)
  const payload = {
    format: 'invest-dashboard-backup',
    version: 1,
    generated_at: new Date().toISOString(),
    tables,
  }
  if (Buffer.byteLength(JSON.stringify(payload)) > 10_000_000) {
    throw new Error('복원 가능한 백업 파일 크기(10MB)를 초과했습니다.')
  }
  return payload
}
