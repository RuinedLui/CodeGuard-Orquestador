import asyncio
import os
import secrets
import subprocess
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles


ROOT = Path(__file__).resolve().parent
WEB_DIST = ROOT / "web" / "dist"
basic = HTTPBasic(realm="CodeGuard")


@asynccontextmanager
async def lifespan(app: FastAPI):
    password = os.environ.get("CODEGUARD_WEB_PASSWORD", "")
    if len(password) < 24 or not password.isascii():
        raise RuntimeError("Set CODEGUARD_WEB_PASSWORD to at least 24 ASCII characters.")
    if not (WEB_DIST / "index.html").is_file():
        raise RuntimeError("Build React with npm run web:build before starting FastAPI.")
    engine = ROOT / "dist" / "src" / "server.js"
    if not engine.is_file():
        raise RuntimeError("Build the TypeScript engine with npm run build.")

    port = int(os.environ.get("CODEGUARD_ENGINE_PORT", "3001"))
    token = secrets.token_urlsafe(32)
    env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(port), "CODEGUARD_API_TOKEN": token}
    env.pop("CODEGUARD_WEB_PASSWORD", None)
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
            app.state.password = password.encode("ascii")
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


def require_access(request: Request, credentials: HTTPBasicCredentials = Depends(basic)):
    username_ok = secrets.compare_digest(credentials.username.encode("ascii"), b"codeguard")
    password_ok = secrets.compare_digest(credentials.password.encode("ascii"), request.app.state.password)
    if not (username_ok and password_ok):
        raise HTTPException(401, "Unauthorized", headers={"WWW-Authenticate": 'Basic realm="CodeGuard"'})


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
        if origin:
            try:
                source = urlsplit(origin)
            except ValueError:
                raise HTTPException(403, "Invalid origin") from None
            if source.scheme not in {"http", "https"} or source.netloc != request.headers.get("host"):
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


@app.api_route("/{path:path}", methods=["GET", "HEAD"], dependencies=[Depends(require_access)])
async def dashboard(request: Request, path: str):
    return await web.get_response(web.get_path(request.scope), request.scope)


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.environ.get("CODEGUARD_WEB_HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "8000")),
        timeout_graceful_shutdown=10,
    )
