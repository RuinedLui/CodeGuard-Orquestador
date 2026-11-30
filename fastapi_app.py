import asyncio
import json
import os
import re
import secrets
import subprocess
import tempfile
from contextlib import asynccontextmanager
from html import escape
from pathlib import Path

import httpx
import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from web_auth import has_access, read_oauth_settings, read_public_origin, require_access, router as auth_router


ROOT = Path(__file__).resolve().parent
WEB_DIST = ROOT / "web" / "dist"


def demo_report():
    env = {**os.environ, "CBM_ENABLED": "false", "GEMINI_API_KEY": ""}
    env.pop("GITHUB_OAUTH_CLIENT_SECRET", None)
    env.pop("CODEGUARD_REVIEW_TOKEN", None)
    with tempfile.TemporaryDirectory() as directory:
        output = Path(directory) / "demo.json"
        subprocess.run(
            ["node", "dist/src/cli.js", "--project", "examples/demo-project", "--dry-run", "--out", str(output)],
            cwd=ROOT, env=env, check=True, timeout=20,
            stdout=subprocess.DEVNULL,
        )
        return json.loads(output.read_text(encoding="utf-8"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.public_origin = read_public_origin()
    app.state.oauth = read_oauth_settings(app.state.public_origin)
    app.state.review_token = os.environ.get("CODEGUARD_REVIEW_TOKEN", "")
    if app.state.review_token and not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", app.state.review_token):
        raise RuntimeError("CODEGUARD_REVIEW_TOKEN must be 32 to 128 URL-safe characters.")
    if not (WEB_DIST / "index.html").is_file():
        raise RuntimeError("Build React with npm run web:build before starting FastAPI.")
    engine = ROOT / "dist" / "src" / "server.js"
    if not engine.is_file():
        raise RuntimeError("Build the TypeScript engine with npm run build.")

    port = int(os.environ.get("CODEGUARD_ENGINE_PORT", "3001"))
    token = secrets.token_urlsafe(32)
    env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(port), "CODEGUARD_API_TOKEN": token}
    env.pop("GITHUB_OAUTH_CLIENT_SECRET", None)
    env.pop("CODEGUARD_REVIEW_TOKEN", None)
    app.state.demo = await asyncio.to_thread(demo_report)
    process = subprocess.Popen(["node", str(engine)], cwd=ROOT, env=env)
    try:
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}",
            headers={"X-CodeGuard-Token": token},
            timeout=httpx.Timeout(120, connect=2),
            trust_env=False,
        ) as client:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("The CodeGuard engine exited during startup.")
                try:
                    probe = await client.get("/api/agents", timeout=1)
                    if probe.status_code == 200:
                        break
                except httpx.RequestError:
                    pass
                await asyncio.sleep(0.1)
            else:
                raise RuntimeError("The CodeGuard engine did not respond to its startup check.")

            app.state.engine = client
            yield
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                await asyncio.to_thread(process.wait, 5)
            except subprocess.TimeoutExpired:
                process.kill()
                await asyncio.to_thread(process.wait)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(auth_router)


@app.get("/", response_class=HTMLResponse)
def landing(request: Request, resultado: bool = False):
    access = '<p>El acceso privado está pendiente de configuración.</p>'
    if has_access(request):
        access = '<a href="/app">Abrir panel privado</a><form action="/auth/logout" method="post"><button>Cerrar sesión</button></form>'
    elif request.app.state.oauth is not None:
        access = '<a href="/auth/github">Entrar con GitHub</a>'
    elif request.app.state.review_token:
        access = '<p>Abre el enlace de invitación que te compartieron.</p>'

    result = ''
    if resultado:
        report = request.app.state.demo
        agents = ''.join(f'<li>{escape(agent["agent"])}</li>' for agent in report["agents"])
        result = f'<h2>Resultado de la simulación</h2><p>{len(report["findings"])} hallazgos · 0 tokens</p><ul>{agents}</ul>'

    return HTMLResponse(f'''<!doctype html>
<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CodeGuard AI</title>
<style>
html{{color-scheme:dark}}body{{font:1rem system-ui;background:#10141e;color:#edf2ff;margin:0}}
main{{max-width:44rem;margin:4rem auto;padding:0 1.5rem}}section{{background:#1a2334;border:1px solid #36455e;border-radius:1rem;padding:1.5rem;margin:1rem 0}}
h1{{font-size:clamp(2rem,8vw,4rem);margin:0 0 1.5rem}}h2{{margin-top:0}}p{{line-height:1.5}}a{{color:#a5e2ff}}a:focus-visible,button:focus-visible{{outline:3px solid #a5e2ff}}form{{margin-top:1rem}}li{{margin:.4rem 0}}
</style><main><h1>CodeGuard AI</h1>
<section><h2>Demo pública</h2><p>Prueba la simulación con el proyecto de ejemplo. La demo no llama a Gemini.</p>
<a href="/?resultado=true">Probar simulación</a>{result}</section>
<section><h2>Panel privado</h2><p>Carga proyectos, ejecuta auditorías y descarga los informes.</p>{access}</section>
</main></html>''', headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@app.get("/healthz")
async def health(request: Request):
    try:
        response = await request.app.state.engine.get("/api/agents", timeout=2)
        if response.status_code == 200:
            return {"status": "ok"}
    except httpx.RequestError:
        pass
    raise HTTPException(503, "CodeGuard engine unavailable")


@app.api_route("/api/{path:path}", methods=["GET", "POST", "DELETE"], dependencies=[Depends(require_access)])
async def engine_api(request: Request):
    if request.method in {"POST", "DELETE"}:
        origin = request.headers.get("origin")
        if request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "Cross-origin modification")
        if origin is not None and origin != request.app.state.public_origin:
            raise HTTPException(403, "Cross-origin modification")

    client = request.app.state.engine
    raw_path = request.scope["raw_path"]
    if not raw_path.startswith(b"/api/"):
        raise HTTPException(404, "API route unavailable")
    query = request.scope["query_string"]
    target = client.base_url.copy_with(raw_path=raw_path + (b"?" + query if query else b""))
    headers = {}
    if content_type := request.headers.get("content-type"):
        headers["Content-Type"] = content_type
    is_events = raw_path.endswith(b"/events") and request.method == "GET"
    outgoing = client.build_request(
        request.method,
        target,
        headers=headers,
        content=request.stream() if request.method == "POST" else None,
        timeout=httpx.Timeout(None, connect=2, write=120, pool=2) if is_events else httpx.USE_CLIENT_DEFAULT,
    )
    try:
        upstream = await client.send(outgoing, stream=is_events)
    except httpx.RequestError:
        raise HTTPException(502, "CodeGuard engine unavailable") from None

    headers = {name: upstream.headers[name] for name in ("content-type", "cache-control") if name in upstream.headers}
    if upstream.headers.get("content-type", "").startswith("text/event-stream"):
        async def events():
            try:
                async for chunk in upstream.aiter_raw():
                    yield chunk
            finally:
                await upstream.aclose()

        return StreamingResponse(events(), status_code=upstream.status_code, headers=headers)

    try:
        return Response(await upstream.aread(), status_code=upstream.status_code, headers=headers)
    finally:
        await upstream.aclose()


web = StaticFiles(directory=WEB_DIST, html=True, check_dir=False)


@app.get("/app")
async def private_dashboard(request: Request):
    if not has_access(request):
        return RedirectResponse("/", status_code=303, headers={"Cache-Control": "no-store"})
    return FileResponse(WEB_DIST / "index.html", headers={"Cache-Control": "no-store"})


@app.api_route("/{path:path}", methods=["GET", "HEAD"], dependencies=[Depends(require_access)])
async def dashboard(request: Request, path: str):
    return await web.get_response(web.get_path(request.scope), request.scope)


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.environ.get("CODEGUARD_WEB_HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "8000")),
        timeout_graceful_shutdown=10,
        access_log=False,
    )
