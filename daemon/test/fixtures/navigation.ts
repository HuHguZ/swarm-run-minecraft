import type { TestContext } from 'node:test'

/** У теста есть только один драйвер движения. Не наследуем режим внешнего прогона. */
export function navigationMode (t: TestContext, nav: boolean, knowledge?: 'rsg' | 'ssg' | 'scan') {
  const prev = process.env.ND_USE_NAV
  const prevKnowledge = process.env.ND_KNOWLEDGE
  process.env.ND_USE_NAV = nav ? '1' : '0'
  if (knowledge) process.env.ND_KNOWLEDGE = knowledge
  t.after(() => {
    if (prev === undefined) delete process.env.ND_USE_NAV
    else process.env.ND_USE_NAV = prev
    if (!knowledge) return
    if (prevKnowledge === undefined) delete process.env.ND_KNOWLEDGE
    else process.env.ND_KNOWLEDGE = prevKnowledge
  })
}
