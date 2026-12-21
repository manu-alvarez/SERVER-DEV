#!/usr/bin/env python3
"""Actual Chromium MV3 local extension acceptance in a fresh temporary profile."""
import argparse
import json
from pathlib import Path
import tempfile
from playwright.sync_api import sync_playwright

parser=argparse.ArgumentParser()
parser.add_argument("project",type=Path)
parser.add_argument("--screenshot",type=Path,required=True)
args=parser.parse_args()
extension=(args.project/"chromium").resolve()
assert (extension/"manifest.json").is_file()
errors=[]; external=[]
with tempfile.TemporaryDirectory(prefix="uiep-mv3-profile-") as profile, sync_playwright() as pw:
    context=pw.chromium.launch_persistent_context(profile,channel="chromium",headless=True,viewport={"width":420,"height":700},args=[f"--disable-extensions-except={extension}",f"--load-extension={extension}","--disable-background-networking"])
    try:
        def route(r):
            if r.request.url.startswith(("http://","https://")):
                external.append(r.request.url)
                r.abort()
            else:r.continue_()
        context.route("**/*",route)
        page=context.new_page()
        page.goto("chrome://extensions/")
        item=page.locator("extensions-item").filter(has_text="UIEP")
        item.wait_for(timeout=15000)
        extension_id=item.evaluate("(node) => node.data.id")
        assert extension_id and len(extension_id)==32
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(f"chrome-extension://{extension_id}/popup.html")
        page.get_by_text("Listo.",exact=True).wait_for()
        assert page.locator("h1").inner_text()=="Tablero <img src=x onerror=alert(1)>"
        assert page.locator("img").count()==0
        assert page.evaluate("chrome.runtime.getManifest().permissions")==["storage"]
        page.get_by_label("Nueva tarea o nota").fill("Nota de prueba <script>no ejecutar</script>")
        page.get_by_role("button",name="Añadir").click()
        page.get_by_text("Nota de prueba <script>no ejecutar</script>",exact=True).wait_for()
        page.get_by_role("button",name="Completar").click()
        page.get_by_text("1 completadas · 1 / 80").wait_for()
        page.reload();page.get_by_text("1 completadas · 1 / 80").wait_for()
        page.get_by_role("button",name="Reabrir").click();page.get_by_text("0 completadas · 1 / 80").wait_for()
        page.once("dialog",lambda d:d.accept("Nota editada"))
        page.get_by_role("button",name="Editar").click();page.get_by_text("Nota editada",exact=True).wait_for()
        with page.expect_download() as downloaded:page.get_by_role("button",name="Exportar JSON").click()
        data=json.loads(Path(downloaded.value.path()).read_text())
        assert data["items"][0]["text"]=="Nota editada"
        page.locator("#file").set_input_files({"name":"import.json","mimeType":"application/json","buffer":json.dumps({"version":1,"items":[{"id":"fixture-import","text":"Tarea importada","done":False}]}).encode()})
        page.get_by_text("Tarea importada",exact=True).wait_for()
        page.locator("#file").set_input_files({"name":"bad.json","mimeType":"application/json","buffer":b'{"version":1,"items":[{"id":"fixture-import","text":"conflict","done":false}]}'})
        page.get_by_text("IDs en conflicto; no se ha cambiado el tablero.",exact=True).wait_for()
        assert page.get_by_text("Tarea importada",exact=True).is_visible()
        page.once("dialog",lambda d:d.accept())
        page.locator("li").filter(has_text="Nota editada").get_by_role("button",name="Borrar").click()
        page.get_by_text("0 completadas · 1 / 80").wait_for()
        page.reload();page.get_by_text("Tarea importada",exact=True).wait_for()
        page.get_by_label("Nueva tarea o nota").fill("Nueva tarea de ejemplo")
        page.get_by_role("button",name="Añadir").click()
        page.get_by_text("Nueva tarea de ejemplo",exact=True).wait_for()
        args.screenshot.parent.mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(args.screenshot),full_page=True)
        assert not errors,errors
        assert not external,external
        print(json.dumps({"runtime":"Chromium persistent profile, actual unpacked MV3","extensionIdFound":True,"storagePermissionOnly":True,"createEditCompleteReopenDelete":True,"storageReload":True,"jsonExportImportConflict":True,"markupRenderedAsText":True,"browserErrors":errors,"externalRequests":external,"firefox":"static contract only"},indent=2,ensure_ascii=False))
    finally:context.close()
