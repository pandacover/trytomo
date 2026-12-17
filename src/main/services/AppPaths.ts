// The host supplies an isolated Core root, separate from the application profile.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Context, Layer } from 'effect'

export class AppPaths extends Context.Service<
  AppPaths,
  {
    readonly root: string
    readonly dbFile: string
    readonly configFile: string
    readonly secretsFile: string
  }
>()('tomo/AppPaths') {
  static readonly layer = (root: string) =>
    Layer.sync(AppPaths, () => {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      return AppPaths.of({
        root,
        dbFile: join(root, 'core.db'),
        configFile: join(root, 'config.json'),
        secretsFile: join(root, 'secrets.json')
      })
    })
}
