import type { EngineInterface } from 'claude-code'

export async function windows($: EngineInterface) {
  return (await $.env.get('OS')) === 'Windows_NT'
}

// Windows installs name it python3, python or py, and a python3 that only opens the Store exits with an error.
let found: Promise<string | undefined> | undefined

export async function findPython($: EngineInterface): Promise<string | undefined> {
  const probe = 'import sys;assert sys.version_info[0]==3;sys.stdout.reconfigure(encoding="utf-8");print(sys.executable)'
  for (const argv of [['python3'], ['python'], ['py', '-3']]) {
    const ran = await $.process.run([...argv, '-I', '-c', probe], { cwd: $.plugin.root }).catch(() => undefined)
    if (ran?.exitCode === 0) return ran.stdout.trim()
  }
  return undefined
}

/** What to run the helpers with. Only Windows is searched. */
export async function python($: EngineInterface): Promise<string> {
  if (!(await windows($))) return 'python3'
  found ??= findPython($)
  const path = await found
  if (!path) found = undefined // installed since: look again
  return path ?? 'python3'
}

export const forgetPython = () => void (found = undefined)
