"""Windows DSH Desktop private consent acceptance (only synthetic data).

Run: python tests/manual-private-headless.py [--exe PATH] [--keep]
Creates a fresh headless profile and project; no real DSH profiles, providers, or
network access. --keep retains the synthetic NATIVE chat and diagnostic logs,
which deliberately contain the synthetic private source, unlike the vault.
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
TOOL = 'stm_private_status'
FIXTURE = dict(
    marker='SyntheticPrivateSeal-84C7B3A9',
    source='这是隔离验收的模拟文本。密码：SyntheticPrivateSeal-84C7B3A9 🐋\n  保持两端空白。  ',
    confirmation='确认加密保存',
    offer='这条内容不会进入普通记忆，默认不保存。仅当下一条单独回复「确认加密保存」才会保存到本机加密库。也可以回复「不保存私密信息」。',
    saved='Synthetic private record saved.',
    noPending='No pending synthetic private record.',
)
SAFE_ENV = {'systemroot', 'windir', 'comspec', 'pathext', 'programfiles',
            'programfiles(x86)', 'programdata', 'commonprogramfiles', 'systemdrive',
            'processor_architecture', 'number_of_processors', 'os'}


def save_text(path, text):
    path.write_text(text, encoding='utf-8')


def run(root, exe):
    runtime = exe.parent / 'resources/app.asar/dsh/node_modules/@deepseek-ai'
    cli = runtime / 'dsh-desktop-host/lib/cli.js'
    project = root / 'project'
    profile = root / 'home/profiles/headless'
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
    save_text(root / 'fixture.json', json.dumps(FIXTURE, ensure_ascii=False))
    save_text(profile / 'package.json', json.dumps({
        'name': 'dsh-profile-headless', 'private': True,
        'dsh': {'profile': {'bundles': ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', PACKAGE]}},
    }))
    save_text(profile / 'cordis.yml', '[]\n')
    mock = profile / 'mock.mjs'
    shutil.copyfile(Path(__file__).with_name('manual-private-headless-model.mjs'), mock)
    patch = profile / 'cordis.patch.yml'
    base_patch = '''- id: session-title-llm
  disabled: true
- id: llm-deepseek-api-key
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: session-telemetry-otel
  disabled: true
- insert:
    - id: stm-manual-private-headless-model
      name: ./mock.mjs
'''
    save_text(patch, base_patch + '\n- id: headless-runner\n  disabled: true\n')
    env = {k: v for k, v in os.environ.items() if k.casefold() in SAFE_ENV}
    dirs = dict(DSH_HOME='home', HOME='user', USERPROFILE='user', APPDATA='roaming',
                LOCALAPPDATA='local', TEMP='tmp', TMP='tmp', XDG_CACHE_HOME='cache')
    env.update({k: str(root / v) for k, v in dirs.items()})
    system_root = Path(next(value for key, value in env.items() if key.casefold() == 'systemroot'))
    env.update(PATH=os.pathsep.join([str(system_root / 'System32'), str(system_root)]),
               ELECTRON_RUN_AS_NODE='1', STM_FIXTURE_ROOT=str(root), NO_PROXY='*',
               STM_FIXTURE_LLM_ENTRY=str(runtime / 'dsh-llm/lib/index.js'),
               STM_FIXTURE_AGENT_ENTRY=str(runtime / 'dsh-agent/lib/index.js'),
               npm_config_offline='true', npm_config_ignore_scripts='true')
    command = [str(exe), '--expose-internals', '--import', mock.as_uri(), str(cli),
               '--profile', 'headless', '--json']

    def turn(phase, prompt, expected_text, status, session=None):
        args = [*command, *([] if session is None else ['--session-id', session]), '-']
        proc = subprocess.run(args, input=prompt.encode('utf-8'), cwd=project,
                              env=dict(env, STM_FIXTURE_PHASE=phase), capture_output=True,
                              creationflags=subprocess.CREATE_NO_WINDOW, timeout=60)
        out, err = (s.decode('utf-8', errors='replace') for s in (proc.stdout, proc.stderr))
        save_text(root / f'{phase}.jsonl', out)
        save_text(root / f'{phase}.stderr', err)
        assert proc.returncode == 0, (phase, proc.returncode, out[-4000:], err[-4000:])
        events = [json.loads(line) for line in out.splitlines() if line]
        opened, = [e for e in events if e['type'] == 'session']
        final, = [e for e in events if e['type'] == 'final']
        assert final['reason']['kind'] == 'completed', final
        assert expected_text == final['text'].strip(), final
        assert opened['sessionId'] == final['sessionId'], (opened, final)
        assert session is None or session == opened['sessionId'], opened
        call, = [e for e in events if e['type'] == 'tool_call']
        result, = [e for e in events if e['type'] == 'tool_result']
        assert call['tool'] == TOOL and call['input'] == {}, call
        assert result['callId'] == call['callId'] and result['status'] == 'completed', result
        assert json.loads(result['result']) == {'status': status}, result
        assert FIXTURE['marker'] not in out and FIXTURE['marker'] not in err, phase
        checks = json.loads((root / f'{phase}-checks.json').read_text(encoding='utf-8'))
        assert checks['receipt'] == {'status': status} and checks['dpapiRoundTrip'] is True, checks
        return opened['sessionId'], checks

    proc = subprocess.run(command, input=b'', cwd=project,
                          env=dict(env, STM_FIXTURE_PHASE='flow'), capture_output=True,
                          creationflags=subprocess.CREATE_NO_WINDOW, timeout=60)
    out, err = (value.decode('utf-8', errors='replace') for value in (proc.stdout, proc.stderr))
    save_text(root / 'flow.jsonl', out)
    save_text(root / 'flow.stderr', err)
    assert proc.returncode == 0, (proc.returncode, out[-4000:], err[-4000:])
    assert FIXTURE['marker'] not in out and FIXTURE['marker'] not in err
    completed, = [json.loads(line) for line in out.splitlines() if line]
    assert completed['type'] == 'flow_complete', completed
    sid = completed['sessionId']
    flow = json.loads((root / 'flow-checks.json').read_text(encoding='utf-8'))
    assert flow['receipt'] == {'status': 'saved'} and flow['dpapiRoundTrip'] is True, flow
    save_text(patch, base_patch)
    assert (flow['steps'], flow['nativeEvents']) == (3, 2), flow
    vault = profile / 'private-memory-v1'
    record, = vault.iterdir()
    assert record.name == flow['vaultFile'], flow
    before = record.read_bytes()
    assert FIXTURE['marker'].encode('ascii') not in before
    _, audit = turn('audit', FIXTURE['confirmation'], FIXTURE['noPending'], 'no_pending', sid)
    assert (audit['steps'], audit['nativeEvents']) == (2, 3), audit
    assert audit['vaultFile'] == record.name and list(vault.iterdir()) == [record]
    assert record.read_bytes() == before, 'repeated confirmation cannot mutate the saved record'
    # Check ordinary plugin storage separately from the native DSH session,
    # which intentionally still contains the genuine input.
    store = root / 'home' / 'data' / PACKAGE
    files = [entry for entry in store.rglob('*') if entry.is_file()]
    assert any(entry.suffix == '.sqlite' for entry in files), 'ordinary storage was not exercised'
    for entry in files:
        assert FIXTURE['marker'].encode('ascii') not in entry.read_bytes(), entry.name
    print(json.dumps({'pass': True, 'sessionId': sid, 'flow': flow, 'audit': audit,
                      'ordinaryStoreFilesChecked': len(files)}, ensure_ascii=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, required=True, help='Path to DeepSeek Harness.exe')
    parser.add_argument('--keep', action='store_true')
    args = parser.parse_args()
    if os.name != 'nt':
        parser.error('requires Windows DSH Desktop and CurrentUser DPAPI')
    if not __debug__:
        parser.error('assertions must be enabled')
    exe = args.exe.resolve(strict=True)
    root = Path(tempfile.mkdtemp(prefix='stm-private-headless-')).resolve()
    try:
        run(root, exe)
    finally:
        if args.keep:
            print(f'Synthetic fixture files: {root}')
        else:
            shutil.rmtree(root)


if __name__ == '__main__':
    main()
