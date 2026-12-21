#!/usr/bin/env python3
"""Local synthetic preview acceptance + screenshots (requires Playwright available)."""
import argparse
import json
import os
from pathlib import Path
import select
import subprocess
import time
import urllib.error
import urllib.request


def get(url):
    try:
        with urllib.request.urlopen(url,timeout=5) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args=parser.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    script=Path(__file__).with_name('start-local-preview.sh')
    process=subprocess.Popen([str(script),'0'],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1,env=os.environ.copy())
    ready=None; screenshots=[]; page_errors=[]; blocked=[]; failed=[]; diagnostic=[]
    try:
        deadline=time.monotonic()+30
        while time.monotonic()<deadline and process.poll() is None:
            if not select.select([process.stdout],[],[],0.5)[0]: continue
            line=process.stdout.readline()
            if line.startswith('UIEP_PREVIEW_READY '):
                ready=json.loads(line.removeprefix('UIEP_PREVIEW_READY ')); break
            if line.strip(): diagnostic.append(line.strip())
        if ready is None: raise RuntimeError('Preview did not become ready: '+str(diagnostic))
        base=ready['url']; origin=base.rstrip('/')
        status,health=get(base+'_uiep/api/health'); assert status==200 and health['status']=='ok'
        status,_=get(base+'_uiep/api/console/overview'); assert status==401
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True)
            context=browser.new_context(viewport={'width':1440,'height':1000},device_scale_factor=1,reduced_motion='reduce')
            def network(route):
                url=route.request.url
                if url.startswith(base) or url==origin or url.startswith(('data:','blob:')): route.continue_()
                else: blocked.append(url.split('?')[0]); route.abort()
            context.route('**/*',network)
            page=context.new_page(); page.on('pageerror',lambda error:page_errors.append(str(error)))
            page.on('response',lambda response: failed.append({'path':response.url.replace(origin,''),'status':response.status}) if response.status >= 400 and response.url.startswith(base) else None)
            page.goto(base,wait_until='domcontentloaded'); page.get_by_label('Contraseña de consola').wait_for(timeout=15000)
            page.screenshot(path=str(args.output/'01-login.png'),full_page=False); screenshots.append('01-login.png')
            page.get_by_label('Contraseña de consola').fill(ready['password']); page.get_by_role('button',name='Entrar').click()
            page.get_by_text('¿Qué quieres crear hoy?').wait_for(timeout=15000)
            overview=page.request.get(base+'_uiep/api/console/overview'); assert overview.status==200
            assert overview.json()['services']['ollama']['ok'] is False
            page.get_by_text('proveedor no disponible o no verificado',exact=True).wait_for(timeout=15000)
            page.screenshot(path=str(args.output/'02-control-center.png'),full_page=False); screenshots.append('02-control-center.png')
            page.goto(base+'#/engineering',wait_until='domcontentloaded'); page.get_by_text('Catálogo de ingeniería',exact=True).wait_for(timeout=15000)
            page.get_by_text('source-project',exact=True).wait_for(timeout=15000)
            assert page.get_by_role('row').count()==21, 'expected header + 20 artifact types'
            page.screenshot(path=str(args.output/'03-catalog.png'),full_page=False); screenshots.append('03-catalog.png')
            prompt_badge=page.get_by_text('ZIP Prompts · render y tests literales sin LLM',exact=True)
            assert prompt_badge.count()==1, 'expected explicit external prompt artifact'
            assert page.get_by_text('ZIP Harness · comprueba outputs capturados sin LLM',exact=True).count()==1
            assert page.get_by_text('ZIP API Contract Lab / extensión MV3 local',exact=True).count()==1
            prompt_badge.scroll_into_view_if_needed()
            page.screenshot(path=str(args.output/'05-prompt-renderer.png'),full_page=False); screenshots.append('05-prompt-renderer.png')
            page.goto(base+'#/dives',wait_until='domcontentloaded'); page.get_by_text('Dives · Observador local',exact=True).wait_for(timeout=15000)
            page.get_by_text('No se muestra ninguna captura.').wait_for(); assert page.get_by_text('Sin sesión',exact=True).is_visible()
            page.screenshot(path=str(args.output/'04-dives.png'),full_page=False); screenshots.append('04-dives.png')
            # Never grant capture permission or click Share screen in a synthetic preview.
            assert not page_errors, page_errors
            context.close(); browser.close()
        print(json.dumps({'health':health['status'],'unauthenticatedOverview':401,'authenticatedOverview':200,'providerOnline':False,'catalogTypes':20,'promptRendererBadge':True,'outputHarnessBadge':True,'mv3SourceProjectBadge':True,'dives':'idle; no permission granted','browserErrors':page_errors,'blockedExternalRequests':blocked,'httpResponses4xx5xx':failed,'screenshots':screenshots,'candidate':'synthetic-local-only'},ensure_ascii=False,indent=2))
    finally:
        process.terminate()
        try: process.wait(timeout=10)
        except subprocess.TimeoutExpired: process.kill(); process.wait()

if __name__=='__main__': main()
