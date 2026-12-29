import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** A test module in a file of its own (`tests.rs`, `wizz_tests.rs`): test code, not the app's. */
export const isRustTestFile = (name: string): boolean => /(^|_)tests\.rs$/.test(name)

/** The text of a Rust module, whether it is one file (`games.rs`) or a folder of them (`games/mod.rs` and the
 * files beside it, in name order), its test files left out. */
export function readRustModule(path: string): string {
  if (existsSync(path)) return readFileSync(path, 'utf8')
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (name.endsWith('.rs') && !isRustTestFile(name)) files.push(full)
    }
  }
  walk(path.replace(/\.rs$/, ''))
  return files.map((f) => readFileSync(f, 'utf8')).join('\n')
}
