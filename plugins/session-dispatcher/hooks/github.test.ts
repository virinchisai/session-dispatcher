import { expect, mock, test } from 'claude-code/testing'
import { draftRows, gitFolders, isRead, match, openClaims, runsPost } from './github'

test('the agents can run read commands only', async () => {
  for (const command of [
    'gh pr view 12 --repo acme/api --json title,body --jq .title',
    "gh pr diff 12 -R acme/api | grep -n 'a|b; c > d' | head -40",
    '/usr/local/bin/gh api repos/acme/api/pulls/12/comments?per_page=5 --jq ".[].body"',
    'gh run view 9 --log-failed | tail -50',
    'git -C /x/api log --oneline -5 -- src/a.ts',
    "sed -n '10,60p' src/a.ts",
    'gh pr view https://github.com/acme/api/pull/12 --json files',
    'gh pr view 12 --repo=acme/api',
    'gh api repos/a/b/contents/x --jq .content | base64 -d',
    "git log -S 'foo' --format=%h", 'git log -p --follow -n5 -- a.ts', 'git log -5 -L 1,9:a.ts', 'git show --stat abc', 'git diff --stat main...HEAD', 'git blame -L 10,20 a.ts',
    "git grep -nE 'a|b' HEAD -- src", 'git grep -i -C3 -e foo', 'git status -sb', 'git ls-files --others --exclude-standard', 'git ls-tree -r --name-only HEAD', 'git merge-base --is-ancestor a b', 'git rev-parse --abbrev-ref HEAD',
  ]) expect([command, isRead(command)]).toEqual([command, true])
  for (const command of [
    'gh pr comment 12 --body hi', 'gh pr review 12 --approve', 'gh pr merge 12', 'gh issue close 1', 'gh pr checkout 12', 'gh pr edit 1 --title x',
    'gh api repos/a/b/issues/1/comments -f body=hi', 'gh api -XPOST repos/a/b/merges', 'gh api --method=POST x', 'gh api -iX POST x', 'gh api x --input f', 'gh api graphql', 'gh api https://evil.example/x', 'gh api --hostname evil.example x',
    'git push', 'git -C /x push origin main', 'git commit -m x', 'git -c core.pager=x log', 'git diff --output=f', 'git grep -Osh x', 'git config a b', 'git grep -nOsh x', 'git grep --open=sh x', 'git grep --op=sh x', 'git diff --outp=f', 'git log --ext-d',
    'git grep -e -- -Osh x', 'git log -S -- --output=f', 'git diff --textconv', 'git blame --contents f a.ts', 'git constructor',
    'gh pr view 1 -R evil.example/a/b', 'gh pr view 1 -Revil.example/a/b', 'gh pr view 1 --repo=evil.example/a/b', 'gh repo view evil.example/a/b', 'gh pr view https://evil.example/a/b/pull/1', 'gh repo view git@evil.example:a/b',
    'gh pr view 1; gh pr merge 1', 'gh pr view 1 && git push', 'gh pr view 1\ngit push', 'cat $(git push)', 'cat "$(git push)"', 'cat `git push`', 'cat a > b', 'cat <(git push)',
    '/tmp/x/gh pr view 1', '/x/../usr/local/bin/gh pr view 1', 'git -C /x', 'FOO=1 git push', 'env git push', 'bash -c "git push"', 'xargs gh pr merge', 'gh pr list | xargs gh pr merge', 'gh pr list | sh',
    "sed -n 'w f' a", "sed -n '1p' -i a", 'sed -i s/a/b/ f', 'tee f', 'python3 -c x', '', '|', "cat 'open",
  ]) expect([command, isRead(command)]).toEqual([command, false])
})

test('a draft becomes one row that needs the user', async () => {
  const one = { thread: 'api#7', state: 'draft', agent: 'advisor', title: 'Retry' }
  expect(draftRows(JSON.stringify({ events: { a: one, b: one, c: { ...one, state: 'posted' } } }), 'p').map(row => row.item)).toEqual(['api#7 Retry'])
  expect(draftRows('', 'p')).toEqual([])
  expect(draftRows('{', 'p').length).toBe(1)
})

test('the guard stops a watcher agent, and nobody else', async ($, on) => {
  const ran: string[] = []
  mock.env(on, {}) // the guard asks which system this is, to name Python
  on('agent.list', () => ({ value: [{ id: 'a1', type: 'session-dispatcher:advisor' }, { id: 'a2', type: 'general-purpose' }, { id: 'a3', type: 'session-dispatcher:patcher' }] as any }))
  // events.py decides about paths; its own test covers how.
  on('process.run', (_: unknown, e: any) => {
    const [question, path] = (e.argv ?? e.command ?? e[0]).slice(-2)
    return { value: { exitCode: 0, stdout: { inside: '/x/wt/a.ts', checkout: '/x/api' }[question as 'inside'] === path ? 'yes\n' : 'no\n', stderr: '' } } as any
  })
  on('tool.call', (_: unknown, e: any) => {
    ran.push(`${e.agentId ?? 'main'} ${e.command ?? e.tool}`)
    return { result: 'ok' } as any
  })
  const call = (agentId: string | undefined, input: object) => $.tool.call({ ...input, ...(agentId ? { agentId } : {}) } as any) as Promise<any>
  for (const [who, input] of [
    ['a1', { tool: 'Bash', command: 'gh pr comment 1 --body hi' }],
    ['a1', { tool: 'Write', file_path: '/x/wt/a.ts', content: '' }],
    ['a1', { tool: 'Bash', command: 'git -C /x/planted log' }],
    ['a3', { tool: 'Write', file_path: '/x/a.ts', content: '' }],
    ['a3', { tool: 'Edit', file_path: '/x/wt/.git/config' }],
    ['a3', { tool: 'Bash', command: 'npm test' }],
    ['a3', { tool: 'Bash', command: 'git push' }],
    ['a3', { tool: 'WebFetch', url: 'https://x' }],
  ] as const) expect([who, input, Boolean((await call(who, input)).deny)]).toEqual([who, input, true])
  await call('a1', { tool: 'Bash', command: 'gh pr view 1' })
  await call('a1', { tool: 'Bash', command: 'git -C /x/api log' })
  await call('a3', { tool: 'Edit', file_path: '/x/wt/a.ts' })
  await call('a2', { tool: 'Bash', command: 'git push' })
  await call(undefined, { tool: 'Bash', command: 'git push' })
  expect(ran).toEqual(['a1 gh pr view 1', 'a1 git -C /x/api log', 'a3 Edit', 'a2 git push', 'main git push'])
  expect(gitFolders("git -C /a log | grep -n x")).toEqual(['/a'])
})

test('files go to the agent named after the thread, or to the session that claimed it', async () => {
  const held = { files: ['src/a.ts'], more: 0, at: '2030-01-01T00:00:00Z' }
  const claims = openClaims('| item | session | assigned | status |\n| :- | :- | :- | :- |\n| Web#3 re-check | one [abcd12] | 1 | open |\n| api#9 | one | 1 | done |\n')
  const ledger = JSON.stringify({ files: { 'api#12': held, 'acme-Web#3': held, 'api#1': held, 'api#9': held } })
  const seats = [{ id: 'boss', name: 'Dispatcher', agents: [{ id: 'a1', name: 'reviewer api#12' }] }, { id: 'abcd1234', name: 'one', agents: [] }]
  expect(match(ledger, claims, seats).map(one => [one.thread, one.to])).toEqual([['api#12', 'boss a1'], ['acme-Web#3', 'abcd1234'], ['api#1', ''], ['api#9', '']])
  const known = JSON.stringify({ people: ['ann', 'bob'], files: { 'api#12': { ...held, by: 'bob' }, 'api#1': held } })
  expect(match(known, claims, seats).map(one => [one.by, one.shirt])).toEqual([['bob', 1], ['', -1]])
  expect(match('{', claims, seats)).toEqual([])
})

test('an agent cannot post a draft itself', () => {
  expect(isRead('python3 -I /p/hooks/post.py api#1 reviewer abc')).toBe(false)
  expect(runsPost('cd /p && python3 -I hooks/post.py api#1 reviewer abc')).toBe(true)
  expect(runsPost('python3 -c "import events; events.post_by_hand(a, b, c)"')).toBe(true)
  expect(runsPost('python3 -c "from events import review"')).toBe(true)
  expect(runsPost('python3 -I C:\\p\\HOOKS\\Post.py api#1 reviewer abc')).toBe(true)
  expect(runsPost('python3 hooks/./post.py api#1 reviewer abc')).toBe(true)
  expect(runsPost('cd /p/hooks && python3 -I post.py api#1 reviewer abc')).toBe(true)
  expect(runsPost('python3 -I /p/skills/github-watch/events.py list')).toBe(false)
})
