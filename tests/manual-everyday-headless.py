"""Windows DSH Desktop manual acceptance: python tests/manual-everyday-headless.py.

Runs the working tree with a scripted model, not a provider/API. Pass --keep to
retain the synthetic JSONL/host logs and isolated session for inspection.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

REPO = Path(__file__).resolve().parents[1]
PACKAGE = 'dsh-standalone-memory'
SOURCE = '我的雾灯盒放在杉木柜第二层。'
QUESTION = '我的雾灯盒放在哪儿？'
ANSWER = '你之前说，雾灯盒放在杉木柜第二层。'
TOOL = 'stm_recall_context'
SAFE_ENV = {'systemroot', 'windir', 'comspec', 'path', 'pathext', 'programfiles',
            'programfiles(x86)', 'programdata', 'commonprogramfiles', 'systemdrive',
            'processor_architecture', 'number_of_processors', 'os'}


def save_text(path, text):
    path.write_text(text, encoding='utf-8')


def run(root, exe, cli):
    home = root / 'home'
    project = root / 'project'
    profile = home / 'profiles' / 'headless'
    module = profile / 'node_modules' / PACKAGE
    module.mkdir(parents=True)
    for name in ('project', 'user', 'roaming', 'local', 'tmp', 'cache'):
        (root / name).mkdir()
    manifest = json.loads((REPO / 'package.json').read_text(encoding='utf-8'))
    for entry in ['package.json', *manifest['files']]:
        src = REPO / entry
        (module / entry).parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, module / entry)
        else:
            shutil.copyfile(src, module / entry)
    save_text(profile / 'package.json', json.dumps({
        'name': 'dsh-profile-headless', 'private': True,
        'dsh': {'profile': {'bundles': ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', PACKAGE]}},
    }))
    save_text(profile / 'cordis.yml', '[]\n')
    shutil.copyfile(Path(__file__).with_name('manual-everyday-headless-model.mjs'), profile / 'mock.mjs')
    save_text(profile / 'cordis.patch.yml', '''- id: session-title-llm
  disabled: true
- id: llm-deepseek-api-key
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: session-telemetry-otel
  disabled: true
- insert:
    - id: stm-manual-everyday-headless-model
      name: ./mock.mjs
''')
    env = {k: v for k, v in os.environ.items() if k.casefold() in SAFE_ENV}
    dirs = dict(DSH_HOME='home', HOME='user', USERPROFILE='user', APPDATA='roaming',
                LOCALAPPDATA='local', TEMP='tmp', TMP='tmp', XDG_CACHE_HOME='cache')
    env.update({k: str(root / v) for k, v in dirs.items()})
    env.update(ELECTRON_RUN_AS_NODE='1', STM_FIXTURE_ROOT=str(root), NO_PROXY='*',
               npm_config_offline='true', npm_config_ignore_scripts='true')
    command = [str(exe), '--expose-internals', str(cli), '--profile', 'headless', '--json']

    def turn(phase, prompt, session=None):
        args = [*command, *([] if session is None else ['--session-id', session]), prompt]
        proc = subprocess.run(args, cwd=project, env=dict(env, STM_FIXTURE_PHASE=phase),
                              capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW, timeout=45)
        out, err = (s.decode('utf-8', errors='replace') for s in (proc.stdout, proc.stderr))
        save_text(root / f'{phase}.jsonl', out)
        save_text(root / f'{phase}.stderr', err)
        assert proc.returncode == 0, (phase, proc.returncode, out[-4000:], err[-4000:])
        events = [json.loads(line) for line in out.splitlines() if line]
        opened, = [e for e in events if e['type'] == 'session']
        final, = [e for e in events if e['type'] == 'final']
        assert final['reason']['kind'] == 'completed', final
        assert opened['sessionId'] == final['sessionId'], (opened, final)
        assert session is None or session == opened['sessionId'], opened
        return opened['sessionId'], final, events

    sid, seed, seed_events = turn('seed', SOURCE)
    assert seed['text'].strip() == '知道了。', seed
    assert not any(e['type'] == 'tool_call' for e in seed_events), seed_events
    _, final, events = turn('recall', QUESTION, sid)
    assert final['text'].strip() == ANSWER, final
    call, = [e for e in events if e['type'] == 'tool_call']
    result, = [e for e in events if e['type'] == 'tool_result']
    assert call['tool'] == TOOL and call['input'] == {}, call
    assert result['callId'] == call['callId'] and result['status'] == 'completed', result
    assert json.loads(result['result'])['candidates'][0]['excerpt'] == SOURCE, result
    checks = json.loads((root / 'checks.json').read_text(encoding='utf-8'))
    assert checks['steps'] == 2 and checks['loggedToolResults'] == 1, checks
    _, audit, audit_events = turn('audit', '这是隔离验收的日志检查轮。', sid)
    assert audit['text'].strip() == '已完成隔离检查。', audit
    assert not any(e['type'] == 'tool_call' for e in audit_events), audit_events
    durable = json.loads((root / 'durable-checks.json').read_text(encoding='utf-8'))
    assert durable['runtimeEvents'] >= 1 and durable['loggedToolResults'] == 1, durable
    print(json.dumps({'pass': True, 'sessionId': sid, 'final': final['text'].strip(),
                      'tool': TOOL, **checks, 'durable': durable}, ensure_ascii=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, required=True, help='Path to DeepSeek Harness.exe')
    parser.add_argument('--keep', action='store_true')
    args = parser.parse_args()
    exe = args.exe.resolve(strict=True)
    cli = exe.parent / 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
    root = Path(tempfile.mkdtemp(prefix='stm-everyday-headless-')).resolve()
    try:
        run(root, exe, cli)
    finally:
        if args.keep:
            print(f'Synthetic fixture files: {root}')
        else:
            shutil.rmtree(root)


if __name__ == '__main__':
    main()
