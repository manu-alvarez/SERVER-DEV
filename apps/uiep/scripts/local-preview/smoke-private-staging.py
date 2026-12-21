#!/usr/bin/env python3
"""One private-staging acceptance: real UI, auth, export, loopback and cleanup."""
import argparse
import http.client
import json
import runpy
import socket
import urllib.parse
from pathlib import Path

p8 = runpy.run_path(str(Path(__file__).with_name('smoke-p8-preview.py')))
Preview, Smoke, check = p8['Preview'], p8['Smoke'], p8['check']

def request(port, path, headers=None):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        connection.request('GET', path, headers=headers or {})
        response = connection.getresponse()
        return response.status
    finally:
        connection.close()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    check(not any(args.output.iterdir()), 'Use a new empty evidence directory')
    from playwright.sync_api import sync_playwright, expect
    preview = Preview('start-private-staging.sh', 'synthetic-private-staging')
    with preview as ready, sync_playwright() as pw:
        port = urllib.parse.urlsplit(ready['url']).port
        directory = Path(ready['dataDir'])
        check(ready['cleanupOnStop'] and directory.is_dir() and directory.stat().st_mode & 0o777 == 0o700, 'Temporary private data directory')
        checks = {
            'wrongHost': request(port,'/_uiep/api/health', {'Host':'example.invalid'}),
            'wrongOrigin': request(port,'/_uiep/api/health', {'Origin':'https://example.invalid'}),
            'legacyApiDisabled': request(port,'/_uiep/api/templates'),
            'legacySpecUnauthenticated': request(port,'/_uiep/api/specs'),
        }
        check(checks == {'wrongHost':403,'wrongOrigin':403,'legacyApiDisabled':404,'legacySpecUnauthenticated':401}, 'Private staging route boundary')
        browser = pw.chromium.launch(headless=True, args=['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        context = browser.new_context(viewport={'width':1440,'height':1000}, reduced_motion='reduce', accept_downloads=True, service_workers='block')
        try:
            smoke = Smoke(args.output, ready, context.new_page(), context, expect)
            smoke.start_tracking()
            smoke.login()
            smoke.create('skill-pack')
            payload = smoke.preset()
            payload.update({'id':'p9-staging-skill','version':'1.0.0'})
            marker = 'Prueba de staging privado.'
            payload['skills'][0]['instructions'] += ' ' + marker
            smoke.edit(payload)
            smoke.validate('skill-pack')
            result = smoke.generate('SkillPack','p9-staging-skill','1.0.0')
            contents, _ = smoke.export_generation(result,'private-staging-skill')
            smoke.verify_skill(contents,result,marker)
            smoke.shot('02-private-staging-generated')
            smoke.sandbox_inactive()
            smoke.finalize()
        finally:
            context.close()
            browser.close()
    check(preview.process.poll() == 0, 'Staging process did not exit cleanly')
    check(not directory.exists(), 'Fresh synthetic session remained after graceful shutdown')
    with socket.socket() as connection:
        connection.settimeout(1)
        check(connection.connect_ex(('127.0.0.1',port)) != 0, 'Loopback port is still open')
    report = {**smoke.report, 'candidate':'P9 private staging', 'securityBoundary':checks,'syntheticDirectoryRemoved':True,'listenerStopped':True,'processExitCode':0}
    (args.output/'p9-smoke-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print('P9 private staging PASS: auth, exact ZIP, sandbox disabled, host/origin rejected, cleanup and socket closed.')

if __name__ == '__main__':
    main()
