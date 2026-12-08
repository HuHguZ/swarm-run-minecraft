'use strict'
function markPearls (marks, inventory, seconds) {
  const n = (Number(inventory.ender_pearl) || 0) + (Number(inventory.ender_eye) || 0)
  if (n >= 10 && marks.pearls10 === undefined) marks.pearls10 = seconds / 60
  return marks
}
export function barterReport(text: string, explicitIngots = 0) {
  const bastions = [...text.matchAll(/(бастион[^:\n]*\(ад\)): золотых блоков (\d+), слитков пиглинам (\d+)/gi)]
    .map(m => ({ key: m[1], blocks: m[2], ingots: m[3] }))
  let enclosed = 0, open = 0, dug = 0
  for (const line of text.split('\n')) {
    const skill = /^\[[^\]]+\]\s+\S+\s+(bastion|pearls)\s+\{/.exec(line)?.[1]
    if (skill === 'bastion') {
      const r = /note: Золотых блоков (\d+), сундуков \d+, слитков пиглинам (\d+)/.exec(line)
      if (r) { dug += Number(r[1]); enclosed += Number(r[2]) }
    } else if (skill === 'pearls') {
      open += Number(/note: Поиск торговцев: сделок (\d+) слитков/.exec(line)?.[1] || 0)
    }
  }
  // The skill receipt includes both normal mining trips and standalone PiglinBarter.
  // Older campaign logs report those trips in stage summaries and skill telemetry respectively.
  const ingotsTraded = Math.max(enclosed, bastions.reduce((n, b) => n + Number(b.ingots), 0) + explicitIngots) + open
  const goldBlocks = Math.max(dug, bastions.reduce((n, b) => n + Number(b.blocks), 0))
  return { bastions, ingotsTraded, goldBlocks }
}
export { markPearls }
