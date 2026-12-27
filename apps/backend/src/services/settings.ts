import type { Operator } from '@oratorium/shared'

import type { Deps } from '../deps.ts'

import { setting } from '../db/schema.ts'

export const operatorOf = ({ db }: Pick<Deps, 'db'>): Operator => {
  const kept = new Map(
    db
      .select()
      .from(setting)
      .all()
      .map((row) => [row.key, row.value]),
  )

  return { name: kept.get('operator_name') ?? '', contact: kept.get('operator_contact') ?? '' }
}

export const setOperator = ({ db }: Pick<Deps, 'db'>, { name, contact }: Operator): void => {
  db.transaction((tx) => {
    for (const [key, value] of [
      ['operator_name', name],
      ['operator_contact', contact],
    ] as const) {
      tx.insert(setting)
        .values({ key, value })
        .onConflictDoUpdate({ target: setting.key, set: { value } })
        .run()
    }
  })
}
