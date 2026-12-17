import type { SQLInputValue, StatementSync } from 'node:sqlite'

export interface Sql {
  all: <T>(sql: string, ...params: SQLInputValue[]) => T[]
  one: <T>(sql: string, ...params: SQLInputValue[]) => T | undefined
  run: (sql: string, ...params: SQLInputValue[]) => ReturnType<StatementSync['run']>
  transaction: <A>(f: () => A) => A
}
