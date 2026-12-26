"""Run: python3 -I events_test.py. GitHub is faked; nothing leaves the machine."""
import datetime
import concurrent.futures
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from unittest import mock

spec = importlib.util.spec_from_file_location('events', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'events.py'))
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)

T = '2030-01-01T00:00:00Z'
user = lambda name, kind='User': {'login': name, '__typename': kind}


def thread(n, author, items=(), **more):
    return {'number': n, 'title': f'title {n}', 'url': f'https://x/api/{n}', 'updatedAt': T, 'createdAt': '2020-01-01T00:00:00Z', 'body': '',
            'repository': {'name': 'api', 'nameWithOwner': 'acme/api'}, 'author': user(author), 'assignees': {'nodes': []}, 'timelineItems': {'nodes': list(items)}, **more}


def comment(id, who, body='', kind='User'):
    return {'__typename': 'IssueComment', 'id': id, 'createdAt': T, 'url': f'u/{id}', 'body': body, 'author': user(who, kind)}


def pull(n, author, head, state=None, reviewed=None):
    return {**thread(n, author), 'headRefOid': head, 'commits': {'nodes': [{'commit': {'statusCheckRollup': state and {'state': state}}}]},
            'reviews': {'nodes': [{'commit': {'oid': reviewed}}] if reviewed else []}}


world = {'involves': [], 'review-requested': [], 'reviewed-by': [], 'author': []}


def connect(_):
    def ask(query, variables):
        assert query.startswith('query'), 'only queries'
        if 'headRefName' in query:
            return {'repository': {'defaultBranchRef': {'name': 'main'}, 'issueOrPullRequest': {'headRefName': 'fix', 'isCrossRepository': variables['number'] == 3} if variables['number'] < 9 else {}}}
        if 'number' in variables:
            return {'repository': {'issueOrPullRequest': {'author': {'login': 'ann'}, 'body': 'see src/a.ts, src/a.ts and https://x.y/b/c.html, not e.g.'} if variables['number'] == 2
                                   else {'author': None, 'changedFiles': 31, 'files': {'nodes': [{'path': f'f{i}.py'} for i in range(30)]}}}}
        kind = re.search(r'(?<!-)\b(involves|review-requested|reviewed-by|author):me', variables['q']).group(1)
        # Two pages, so that paging is exercised.
        nodes, half = world[kind], len(world[kind]) // 2
        page = nodes[half:] if variables['after'] else nodes[:half]
        return {'search': {'pageInfo': {'hasNextPage': not variables['after'], 'endCursor': 'c'}, 'nodes': page}}
    return ask, 'me'


with tempfile.TemporaryDirectory() as folder:
    look = lambda **more: ev.scan(folder, connect=connect, **more)
    json.dump({'repos': ['acme/api']}, open(f'{folder}/config.json', 'w'))
    world['author'] = [pull(1, 'me', 'aaa', 'FAILURE')]
    assert look() == {'new': 0, 'ping': False}, 'the first look is only a starting point'

    world['involves'] = [
        thread(2, 'ann', [comment('c1', 'ann', 'hi @me, why does this fail?'), comment('c2', 'ann', 'not for @me-too'), comment('c3', 'me', '@me'), comment('c4', 'ci', '@me', 'Bot')]),
        thread(3, 'me', [comment('c5', 'bob', 'nit'), {'__typename': 'AssignedEvent', 'id': 'a1', 'createdAt': T, 'actor': user('bob'), 'assignee': {'login': 'me'}}]),
        thread(4, 'ann', [comment('c6', 'bob', 'talk between others')]),
        {**thread(11, 'ann', [comment('c8', 'bob', 'done?')]), 'assignees': {'nodes': [user('me')]}},
        {**thread(8, 'ann'), 'createdAt': T.replace('2030', '2099'), 'body': 'cc @Me'},
    ]
    world['review-requested'] = [thread(5, 'ann', [{'__typename': 'ReviewRequestedEvent', 'id': 'r1', 'createdAt': T, 'actor': user('ann'), 'requestedReviewer': {'login': 'me'}}])]
    world['reviewed-by'] = [pull(6, 'ann', 'new', reviewed='old'), pull(7, 'ann', 'same', reviewed='same')]
    world['author'] = [pull(1, 'me', 'bbb', 'FAILURE'), pull(9, 'me', 'ccc', 'SUCCESS'), pull(10, 'me', 'ddd')]
    assert look() == {'new': 8, 'ping': True}
    assert look() == {'new': 8, 'ping': False}, 'the same events are not new again'
    assert look(every=240) == {'new': 0, 'ping': False}, 'another session just looked'

    world['author'][0]['headRefOid'] = 'eee'
    assert look() == {'new': 8, 'ping': True}, 'a newer failure replaces the one nobody took'

    open(f'{folder}/claims.md', 'w').write('| item | session | assigned | status |\n| :- | :- | :- | :- |\n| api#5 | s1 | 1 | open |\n| api#6 | s2 | 1 | done |\n')
    first, second = ev.take(folder), ev.take(folder)
    got = {one['thread']: one for one in first + second}
    assert len(first) == 5 and len(got) == len(first + second) == 7, 'each thread is handed out once'
    assert ev.take(folder) == []
    assert {name: one['events'][0].get('agent', '') for name, one in got.items()} == {
        'api#1': 'investigator', 'api#2': '', 'api#3': '', 'api#5': 'reviewer', 'api#6': 'reviewer', 'api#8': '', 'api#11': ''}
    assert [one['kind'] for one in got['api#3']['events']] == ['comment', 'assigned'], 'one thread, one agent'
    assert got['api#5'].get('claimed_by') == 's1' and 'claimed_by' not in got['api#6']
    assert got['api#2']['events'][0]['mentioned'] and got['api#3']['mine']

    ev.close(folder, 'api#2', 'draft', 'advisor')
    world['involves'][0]['timelineItems']['nodes'].append(comment('c7', 'ann', 'also @me'))
    assert look()['new'] == 1
    assert [one['thread'] for one in ev.take(folder)] == ['api#2'], 'a new comment opens the thread again'
    ev.close(folder, 'api#2', 'posted')
    assert not ev.threads(ev.read(f'{folder}/events.json', {}), ('assigned', 'draft')).get('api#2')
    look()
    assert ev.take(folder) == [], 'closed stays closed'
    assert [one['thread'] for one in ev.take(folder, 'api#6')] == ['api#6'], 'asked for by name, it comes again'

    held = ev.fetch(folder, ['api#2', 'api#5'], connect)
    assert held['api#2']['files'] == ['src/a.ts'] and held['api#2']['more'] == 0, 'an issue names its files'
    assert len(held['api#5']['files']) == 30 and held['api#5']['more'] == 1, 'a pull request changes them'
    assert set(ev.read(f'{folder}/events.json', {})['files']) == {'api#2', 'api#5'}
    assert held['api#2']['by'] == 'ann' and held['api#5']['by'] == '' and ev.read(f'{folder}/events.json', {})['people'] == ['ann'], 'a deleted account has no colour'
    names = {'repos': ['acme/api', 'acme/acme-Web'], 'default': 'acme/api'}
    assert [ev.named(names, item) for item in ('api#5 re-check', 'Web#3', '#7 conflict', 'other#1', 'no number')] == ['api#5', 'acme-Web#3', 'api#7', None, None]
    assert ev.named({'repos': names['repos']}, '#7') is None, 'no repository named: no guess'

    before = ev.read(f'{folder}/events.json', {})['since']

    def fails(_):
        raise RuntimeError('no network')
    assert ev.scan(folder, connect=fails) == {'error': 'no network'}
    assert ev.read(f'{folder}/events.json', {})['since'] == before, 'a failed look loses nothing'

# The patcher's checkout, the record, the lessons and the doctor.
with tempfile.TemporaryDirectory() as folder:
    sh = lambda *args: subprocess.run(args, check=True, capture_output=True)
    sh('git', 'init', '-qb', 'main', f'{folder}/acme/api')
    sh('git', '-C', f'{folder}/acme/api', '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-q', '--allow-empty', '-m', 'x')
    sh('git', '-C', f'{folder}/acme/api', 'branch', 'fix')
    sh('git', 'clone', '-q', f'{folder}/acme/api', f'{folder}/work/api')
    json.dump({'repos': ['acme/api'], 'folders': [f'{folder}/work']}, open(f'{folder}/config.json', 'w'))
    old = '2020-01-01T00:00:00Z'
    event = lambda n, state, mine=True, **more: {'thread': f'api#{n}', 'kind': 'comment', 'agent': '', 'actor': 'ann', 'at': T, 'mine': mine, 'mentioned': False,
                                                 'title': 't', 'url': 'u', 'text': '', 'state': state, 'changed': ev.stamp(ev.now()), **more}
    json.dump({'since': T, 'scanned': old, 'pinged': '', 'failed': '', 'events': {
        'a': event(1, 'assigned'), 'b': event(2, 'draft', mine=False), 'c': event(3, 'draft'), 'd': event(4, 'assigned', changed=old)}}, open(f'{folder}/events.json', 'w'))

    def refused(call, *args, **more):
        try:
            call(*args, **more)
        except SystemExit as err:
            return str(err)
    ev.find_gh = lambda: 'gh'  # the fetch is local git: a machine without GitHub CLI runs this too
    path = ev.worktree(folder, 'api#1', connect=connect)
    assert os.path.isfile(f'{path}/.git') and ev.worktree(folder, 'api#1', connect=connect) == path, 'made once, then used again'
    assert not ev.git(f'{folder}/work/api', 'status', '--porcelain')[1], 'the clone stays clean'
    assert 'not yours' in refused(ev.worktree, folder, 'api#2', connect=connect)
    assert 'fork' in refused(ev.worktree, folder, 'api#3', connect=connect)
    assert 'nothing open' in refused(ev.worktree, folder, 'api#77', connect=connect)
    os.symlink(folder, f'{path}/out')
    assert ev.inside(folder, f'{path}/src/new.py')
    for bad in (f'{path}/.git', f'{path}/.GIT/config', f'{path}/a/.claude/settings.json', f'{path}/../x', f'{path}/out/x', path, 'src/a.py', f'{path}-2/x', '/etc/hosts'):
        assert not ev.inside(folder, bad), bad

    os.makedirs(f'{path}/planted/objects')
    assert ev.checkout(folder, path) and ev.checkout(folder, f'{folder}/work/api')
    for bad in (f'{path}/planted', f'{folder}/acme/api', 'work/api', f'{folder}/work'):
        assert not ev.checkout(folder, bad), bad

    ill = ev.take(folder)
    assert [(one['thread'], one['stuck_since']) for one in ill] == [('api#4', old)] and ev.take(folder) == [], 'the doctor sees a stuck thread once'
    book = ev.read(f'{folder}/events.json', {})
    book['events']['d']['changed'] = old
    json.dump(book, open(f'{folder}/events.json', 'w'))
    assert ev.take(folder) == [] and 'api#4: handed out' in ' '.join(ev.desk(folder)['trouble'])

    os.makedirs(f'{folder}/drafts')
    for agent in ('investigator', 'patcher'):
        ev.close(folder, 'api#1', 'draft', agent, tokens=1000, seconds=90)
        ev.write(ev.draft_path(folder, 'api#1', agent), agent)
    seen = ev.desk(folder)
    assert [(one['agent'], one['text']) for one in seen['drafts'] if one['thread'] == 'api#1'] == [('investigator', 'investigator'), ('patcher', 'patcher')], 'both drafts are kept'
    assert seen['costs'][0] == {'agent': 'investigator', 'runs': 1, 'seconds': 90, 'tokens': 1000, 'total': 1000, 'first': None, 'last': None, 'asis': 0, 'ended': 0}
    ev.close(folder, 'api#1', 'posted', changed=True)
    assert ev.desk(folder)['costs'][1]['asis'] == 0 and ev.desk(folder)['costs'][1]['ended'] == 1

    assert ev.lesson(folder, 'patcher', ' Name the\n test. ') == 1 and ev.kept(folder, 'patcher') == [], 'a proposed lesson is not used'
    ev.lesson(folder, '1', verdict='keep')
    assert ev.kept(folder, 'patcher') == ['Name the test.'] and ev.kept(folder, 'reviewer') == []
    json.dump({**ev.read(f'{folder}/config.json', {}), 'claude': '/usr/bin/false'}, open(f'{folder}/config.json', 'w'))
    assert 'api#3' not in ev.front(folder).split('## New')[0] and 'patcher: 1 runs' in ev.front(folder) and '## Sessions\nnone' in ev.front(folder)
    ev.lesson(folder, '1', verdict='drop')
    assert ev.kept(folder, 'patcher') == [] and refused(ev.lesson, folder, 'boss', 'x') and refused(ev.lesson, folder, 'all', 'x' * 201)

# Studying: the limits, the switch, one claim for two at once, and what the child process may do.
if os.name != 'nt':  # the stand-in claude is a shell script
    with tempfile.TemporaryDirectory() as folder:
        fake, seen = f'{folder}/claude', f'{folder}/seen'
        def answers(said):
            with open(fake, 'w') as file:
                file.write(f"#!/bin/sh\npwd > {seen}\nfor one in \"$@\"; do echo \"$one\" >> {seen}; done\ncat > {seen}.ask\ncat <<'END'\n{said}\nEND\n")
            os.chmod(fake, 0o755)
        def usage(five, week, at=None):
            ev.write(f'{folder}/usage.json', json.dumps({'five_hour': five, 'seven_day': week, 'at': at or ev.stamp(ev.now())}))
        def runs():
            return ev.read(f'{folder}/events.json', {}).get('studies', [])
        good = json.dumps({'total_cost_usd': 0.0412, 'structured_output': {'rule': 'Read the failing test first.', 'source': 'https://example.com/a'}})
        ev.write(f'{folder}/config.json', json.dumps({'claude': fake}))
        answers(good)
        usage(10, 10)
        assert 'options' in ev.study(folder)['skipped'], 'off unless the option is on'
        assert ev.desk(folder)['study']['on'] is None, 'no switch to offer while the option is off'
        ev.write(f'{folder}/config.json', json.dumps({'claude': fake, 'study': True}))
        for five, week in ((60, 10), (10, 60), (None, 10)):
            usage(five, week)
            assert 'skipped' in ev.study(folder), (five, week)
        usage(10, 10, ev.stamp(ev.now() - datetime.timedelta(hours=2)))
        assert 'fresh' in ev.study(folder)['skipped']
        os.remove(f'{folder}/usage.json')
        assert 'fresh' in ev.study(folder)['skipped'] and not runs()
        usage(59.9, 59.9)
        with ev.ledger(folder) as book:
            book['study'] = 'off'
        assert ev.study(folder) == {'skipped': 'turned off'}
        with ev.ledger(folder) as book:
            book['study'], book['events'] = 'on', {'a': {'thread': 'api#1', 'state': 'new'}}
        assert ev.study(folder) == {'skipped': 'agents have work'} and not runs()
        with ev.ledger(folder) as book:
            book['events'] = {}
        assert ev.study(folder) == {'lesson': 1, 'agent': 'reviewer'}
        assert ev.kept(folder, 'reviewer') == [], 'a find is only proposed'
        assert ev.desk(folder)['lessons'][0]['source'] == 'https://example.com/a' and ev.desk(folder)['study']['runs'][0]['usd'] == 0.041
        place, *argv = open(seen).read().splitlines()
        assert not os.path.exists(place) and not place.startswith(os.path.realpath(folder))
        for pair in (('--model', 'haiku'), ('--max-budget-usd', '0.5'), ('--tools', 'WebSearch,WebFetch'), ('--allowedTools', 'WebSearch,WebFetch')):
            assert argv[argv.index(pair[0]) + 1] == pair[1], pair
        assert {'--safe-mode', '--strict-mcp-config', '--no-session-persistence'} <= set(argv)
        assert 'Read the failing' not in ev.front(folder) and '1 reviewer: found on the web' in ev.front(folder), 'web text reaches no session before the user kept it'
        answers(json.dumps({'structured_output': {'rule': 'x' * 201, 'source': 'javascript:alert(1)'}}))
        assert 'failed' in ev.study(folder) and len(ev.desk(folder)['lessons']) == 1 and len(runs()) == 2, 'a bad answer counts and proposes nothing'
        answers(good)
        with concurrent.futures.ThreadPoolExecutor() as pool:
            both = list(pool.map(lambda _: ev.study(folder), range(2)))
        assert sorted(len(one) for one in both) == [1, 2] and len(runs()) == 3, 'two at once: one runs'
        assert '3 of 3' in ev.study(folder)['skipped']
with tempfile.TemporaryDirectory() as folder:
    ev.write(f'{folder}/config.json', json.dumps({'repos': ['acme/api']}))
    asked = []

    def connect(user):
        def ask(query, variables):
            asked.append(variables['q'])
            last = 'me' if len(asked) % 2 else 'ann'
            node = {'number': len(asked), 'title': 'T', 'url': 'u', 'repository': {'name': 'api'}, 'comments': {'nodes': [{'author': {'login': last}}]}}
            return {'search': {'pageInfo': {'hasNextPage': False, 'endCursor': None}, 'nodes': [node]}}
        return ask, 'me'

    seen = ev.mywork(folder, connect, lambda *args: [])
    feed = [{'type': 'PushEvent', 'repo': {'name': 'acme/api'}, 'payload': {'ref': 'refs/heads/fix'}, 'created_at': 'T'},
            {'type': 'PullRequestReviewEvent', 'repo': {'name': 'acme/api'}, 'payload': {'review': {'state': 'APPROVED', 'html_url': 'h'}, 'pull_request': {'number': 7}}, 'created_at': 'T'},
            {'type': 'PushEvent', 'repo': {'name': 'other/repo'}, 'payload': {}, 'created_at': 'T'}]
    assert [(one['what'], one['thread']) for one in ev.told(feed, ['acme/api'])] == [('pushed to fix', 'api'), ('approved', 'api#7')]
    assert [len(one['items']) for one in seen['sections']] == [1, 1, 1, 1, 0], 'a tag I answered last is left out'
    assert all('repo:acme/api is:open' in words for words in asked)
    assert seen['own'] == ['api#4', 'api#6']
    assert ev.mywork(folder, connect) == seen and len(asked) == 6, 'kept for ten minutes'
with tempfile.TemporaryDirectory() as folder:
    ev.write(f'{folder}/config.json', json.dumps({'repos': []}))
    assert ev.mywork(folder, lambda user: 1 / 0)['sections'] == [], 'no repositories: nothing is asked'
    assert 'setup' in ev.mywork(folder, lambda user: 1 / 0), 'Setup is local: shown without repositories'
with tempfile.TemporaryDirectory() as folder:
    ev.write(f'{folder}/config.json', json.dumps({'repos': ['acme/api']}))

    def signed_out(user):
        raise RuntimeError('please run:  gh auth login')

    shown = ev.mywork(folder, signed_out)
    assert shown['sections'] == [] and 'setup' in shown and 'gh auth login' in shown['why'], 'without gh the tabs still load and say why'
    assert not os.path.exists(f'{folder}/work.json'), 'a failure is not kept'
    ev.write(f'{folder}/work.json', json.dumps({'at': '2020-01-01T00:00:00Z', 'sections': [{'title': 'S', 'items': []}], 'done': []}))
    shown = ev.mywork(folder, signed_out)
    assert [one['title'] for one in shown['sections']] == ['S'] and shown['at'] == '2020-01-01T00:00:00Z' and shown['why'], 'a later failure keeps what was read'
with tempfile.TemporaryDirectory() as folder:
    ev.write(f'{folder}/config.json', json.dumps({'repos': ['acme/api']}))
    one = {'thread': 'api#1', 'kind': 'comment', 'agent': 'advisor', 'state': 'draft', 'drafts': ['advisor'], 'changed': '2026-01-01T00:00:00Z', 'title': 'T', 'url': 'https://github.com/acme/api/issues/1'}
    ev.write(f'{folder}/events.json', json.dumps({'events': {'a': one}}))
    os.makedirs(f'{folder}/drafts')
    ev.write(ev.draft_path(folder, 'api#1', 'advisor'), 'note to me\nDRAFT:\n    Looks right.\n')
    shown = ev.desk(folder)['drafts'][0]
    assert shown['post'] == 'Looks right.' and shown['to'] == 'acme/api#1'
    two = {**one, 'url': 'https://github.com/acme/web/issues/1'}
    assert ev.destination([one, two]) is None, 'two repositories under one name: nothing to post to'
    sent = []
    send = lambda *args: sent.append(args)
    try:
        ev.post(folder, 'api#1', 'advisor', 'old', send)
    except SystemExit:
        pass
    assert not sent, 'a changed draft is not posted'
    ev.post(folder, 'api#1', 'advisor', shown['sum'], send)
    assert sent == [('', 'acme/api', '1', 'Looks right.')] and not ev.desk(folder)['drafts']
    try:
        ev.post(folder, 'api#1', 'advisor', shown['sum'], send)
    except SystemExit:
        pass
    assert len(sent) == 1, 'never twice'
    ev.write(f'{folder}/drafts/by-hand.md', 'hello')
    assert [(one['agent'], one['post']) for one in ev.desk(folder)['drafts']] == [('file', '')], 'shown, never posted'
    os.remove(f'{folder}/drafts/by-hand.md')
    ev.write(f'{folder}/events.json', json.dumps({'events': {'a': {**one, 'drafts': ['patcher', 'advisor']}}}))
    ev.write(ev.draft_path(folder, 'api#1', 'patcher'), 'diff')

    def slow(*args):
        raise subprocess.TimeoutExpired('gh', 60)

    try:
        ev.post(folder, 'api#1', 'advisor', shown['sum'], slow)
        raise AssertionError('a timeout is reported')
    except SystemExit as err:
        assert 'may have been posted' in str(err)
    assert [one['agent'] for one in ev.desk(folder)['drafts']] == ['patcher'], 'the other draft stays, the sent one is not offered again'
with tempfile.TemporaryDirectory() as home:
    os.makedirs(f'{home}/.claude/skills/tidy')
    ev.write(f'{home}/.claude/skills/tidy/SKILL.md', 'x')
    ev.write(f'{home}/.claude.json', json.dumps({'mcpServers': {'one': {'env': {'KEY': 'secret-value'}}}, 'projects': {'/a': {'mcpServers': {'two': {}}}}}))
    ev.write(f'{home}/.claude/settings.json', json.dumps({'enabledPlugins': {'p@m': True, 'off@m': False}, 'hooks': {'Stop': [{}]}}))
    os.environ.pop('CLAUDE_CONFIG_DIR', None)
    seen = ev.setup(home)
    assert [one['names'] for one in seen] == [['one', 'two'], ['p@m'], ['tidy'], ['Stop: 1']]
    assert 'secret-value' not in json.dumps(seen)
    os.makedirs(f'{home}/moved')
    ev.write(f'{home}/moved/.claude.json', json.dumps({'mcpServers': {'three': {}}}))
    ev.write(f'{home}/moved/settings.json', json.dumps({'enabledPlugins': {'q@m': True}}))
    os.environ['CLAUDE_CONFIG_DIR'] = f'{home}/moved'
    assert [one['names'] for one in ev.setup(home)] == [['three'], ['q@m'], [], []], 'CLAUDE_CONFIG_DIR is where Claude Code keeps them'
    del os.environ['CLAUDE_CONFIG_DIR']
with tempfile.TemporaryDirectory() as folder:
    ev.write(f'{folder}/config.json', json.dumps({'repos': ['acme/api']}))
    os.makedirs(f'{folder}/drafts')
    sha = 'a' * 40
    ev.write(f'{folder}/drafts/all.md', f'# mine\n\n## 1. ask a person\nnote\n\n## 2. #7: approve\n\n<!-- event: APPROVE commit: {sha} -->\nGood.\n\n---\n\n## 3. #8: reply\n<!-- event: REPLY -->\nThanks.\n')
    seen = ev.desk(folder)['drafts']
    assert [(one['to'], one['event'], one['post']) for one in seen] == [('acme/api#7', 'APPROVE', 'Good.'), ('acme/api#8', 'REPLY', 'Thanks.')], 'only marked sections'
    sent = []
    send = lambda *args: sent.append(args)
    ev.post_by_hand(folder, 'acme/api#7', seen[0]['sum'], send)
    assert sent == [('', 'acme/api', '7', 'Good.', 'APPROVE', sha)]
    try:
        ev.post_by_hand(folder, 'acme/api#7', seen[0]['sum'], send)
    except SystemExit:
        pass
    assert len(sent) == 1 and [one['to'] for one in ev.desk(folder)['drafts']] == ['acme/api#8'], 'once, then gone'
    calls = []

    def run(path, data=None):
        calls.append(path)
        return {'head': {'sha': 'b' * 40}}

    try:
        ev.review('', 'acme/api', '7', 'Good.', 'APPROVE', sha, run)
        raise AssertionError('a moved pull request is not approved')
    except SystemExit:
        assert calls == ['repos/acme/api/pulls/7']
# The skills start events.py through events.sh, which takes whichever Python 3 this system has.
with tempfile.TemporaryDirectory() as folder:
    here = os.path.dirname(os.path.abspath(__file__)).replace(os.sep, '/')
    real = sys.executable.replace(os.sep, '/')

    def through(works):
        """Runs events.sh with only `works` answering; the others fail as a Store alias does."""
        for name in ('python3', 'python', 'py'):
            body = f'[ "$1" = -3 ] && shift\nexec "{real}" "$@"' if name == works else 'exit 9'
            with open(f'{folder}/{name}', 'w', newline='\n') as stub:
                stub.write(f'#!/bin/sh\n{body}\n')
            os.chmod(f'{folder}/{name}', 0o755)
        env = {**os.environ, 'PATH': folder + os.pathsep + os.environ['PATH'], 'CLAUDE_CONFIG_DIR': folder}
        return subprocess.run([shutil.which('sh'), f'{here}/events.sh', 'front'], capture_output=True, text=True, encoding='utf-8', env=env)

    for works in ('python3', 'python', 'py'):
        ran = through(works)
        assert ran.returncode == 0 and ran.stdout.strip(), (works, ran.stderr)
    ran = through('')
    assert ran.returncode == 127 and 'Python 3 was not found' in ran.stderr, ran.stderr

# Windows: claude from an npm install is claude.cmd, which starts only by its full path (simulated).
with tempfile.TemporaryDirectory() as folder:
    ran = []
    ev.write(f'{folder}/config.json', json.dumps({'claude': 'claude', 'study': True}))
    ev.write(f'{folder}/usage.json', json.dumps({'five_hour': 1, 'seven_day': 1, 'at': ev.stamp(ev.now())}))
    with mock.patch.object(ev.shutil, 'which', lambda name, **more: 'C:/npm/claude.cmd'), \
         mock.patch.object(ev.subprocess, 'run', lambda argv, **more: ran.append(argv) or subprocess.CompletedProcess(argv, 0, '[]', '')):
        ev.front(folder)
        ev.study(folder)
    assert [argv[:2] for argv in ran] == [['C:/npm/claude.cmd', 'agents'], ['C:/npm/claude.cmd', '-p']], ran

# A draft holding a provider key is refused before anything is sent; keys are built here so scanners stay quiet.
key = 'gh' + 'p_' + 'a1' * 20
generic = 'pass' + 'word = "' + 'q7' * 8 + '"'
for fake, kind in ((key, 'github-token'), ('sk-' + 'proj-' + 'ab_cd-' * 6, 'openai-key'), ('sk-' + 'svcacct-' + 'ab-cd_' * 6, 'openai-key'), ('sk-' + 'ant-' + 'a1' * 20, 'anthropic-key')):
    assert ev.find_secrets({}, f'see {fake} here') == [kind], kind
assert ev.find_secrets({'secretCheck': None}, key) and not ev.find_secrets({'secretCheck': False}, key), 'only false switches it off'
for body, config, kind, blocked in ((key, {}, 'github-token', True), (generic, {}, 'generic-secret', False), (key, {'secretCheck': False}, '', False)):
    with tempfile.TemporaryDirectory() as home:
        with mock.patch.dict(os.environ, {'CLAUDE_CONFIG_DIR': home}):
            folder = ev.state_dir()
        os.makedirs(folder, exist_ok=True)
        ev.write(f'{folder}/config.json', json.dumps({'repos': ['acme/api'], **config}))
        one = {'thread': 'api#1', 'kind': 'comment', 'agent': 'advisor', 'state': 'assigned', 'changed': '2026-01-01T00:00:00Z', 'title': 'T', 'url': 'https://github.com/acme/api/issues/1'}
        ev.write(f'{folder}/events.json', json.dumps({'events': {'a': one}}))
        ran = subprocess.run([sys.executable, '-I', spec.origin, 'draft', 'api#1', 'advisor'], input=f'DRAFT:\n{body}\n', capture_output=True, text=True, encoding='utf-8',
                             env={**os.environ, 'CLAUDE_CONFIG_DIR': home}, check=True)
        assert ran.stdout.strip().endswith('.md') and '\n' not in ran.stdout.strip(), 'stdout stays the path'
        assert (kind in ran.stderr and body not in ran.stderr) if kind else not ran.stderr, ran.stderr
        ev.write(f'{folder}/drafts/hand.md', f'## 2. #2: reply\n<!-- event: REPLY -->\n{body}\n')
        shown = {one['agent']: one for one in ev.desk(folder)['drafts']}
        assert all(kind in one['warn'] if kind else not one['warn'] for one in shown.values()), shown
        assert all(body not in one['warn'] for one in shown.values())
        sent = []
        send = lambda *args: sent.append(args)
        for act in (lambda: ev.post(folder, 'api#1', 'advisor', shown['advisor']['sum'], send),
                    lambda: ev.post_by_hand(folder, 'acme/api#2', shown['file']['sum'], send)):
            try:
                act()
                assert not blocked, 'a provider key is refused'
            except SystemExit as err:
                assert blocked and kind in str(err) and body not in str(err), err
        assert len(sent) == (0 if blocked else 2), sent
        if blocked:
            with open(f'{folder}/events.json', encoding='utf-8') as file:
                assert body not in file.read()
            assert len(ev.desk(folder)['drafts']) == 2, 'both stay, to be fixed'
print('events.py ok')
