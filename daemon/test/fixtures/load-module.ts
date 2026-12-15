import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { runInThisContext } from 'node:vm'

/** Run one compiled module with local overrides. Real dependencies come from
 * the same build, including when a farm snapshot or an isolated build is used. */
export function loadModuleWithMocks (file: string, overrides: Record<string, any>) {
  const local = createRequire(file)
  const mod = { exports: {} as any }
  const fn = runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${readFileSync(file, 'utf8')}\n})`, { filename: file })
  fn(mod.exports, (id: string) => Object.hasOwn(overrides, id) ? overrides[id] : local(id), mod, file, dirname(file))
  return mod.exports
}
