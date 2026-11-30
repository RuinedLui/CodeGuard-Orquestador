import base64
import hashlib
import os
import secrets
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse, RedirectResponse
from itsdangerous import BadData, URLSafeTimedSerializer


router = APIRouter(prefix="/auth")
signer = URLSafeTimedSerializer(secrets.token_urlsafe(48))
STATE_AGE = 600
SESSION_AGE = 8 * 3600
STATE_COOKIE = "codeguard_oauth"
SESSION_COOKIE = "codeguard_session"


@dataclass(frozen=True)
class GitHubOAuth:
    client_id: str
    client_secret: str
    allowed_id: int
    origin: str

    @property
    def callback(self):
        return f"{self.origin}/auth/github/callback"

    @property
    def secure(self):
        return self.origin.startswith("https://")


def read_oauth_settings():
    client_id = os.environ.get("GITHUB_OAUTH_CLIENT_ID", "")
    client_secret = os.environ.get("GITHUB_OAUTH_CLIENT_SECRET", "")
    allowed_id = os.environ.get("GITHUB_OAUTH_ALLOWED_ID", "")
    if not any((client_id, client_secret, allowed_id)):
        return None
    if not client_id or not client_secret or not allowed_id.isascii() or not allowed_id.isdecimal() or int(allowed_id) <= 0:
        raise RuntimeError("Set GITHUB_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_SECRET and GITHUB_OAUTH_ALLOWED_ID.")
    origin = (os.environ.get("CODEGUARD_PUBLIC_URL") or os.environ.get("RENDER_EXTERNAL_URL")
              or "http://127.0.0.1:8000").rstrip("/")
    url = urlsplit(origin)
    local_http = url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost", "::1"}
    if not url.hostname or url.username is not None or url.path or url.query or url.fragment or (url.scheme != "https" and not local_http):
        raise RuntimeError("CODEGUARD_PUBLIC_URL must be an HTTPS origin or an HTTP loopback origin.")
    return GitHubOAuth(client_id, client_secret, int(allowed_id), origin)


def read_cookie(request: Request, name: str, max_age: int):
    try:
        return signer.loads(request.cookies.get(name, ""), salt=name, max_age=max_age)
    except BadData:
        return None


def has_access(request: Request):
    oauth = request.app.state.oauth
    return oauth is not None and read_cookie(request, SESSION_COOKIE, SESSION_AGE) == oauth.allowed_id


def require_access(request: Request):
    if not has_access(request):
        raise HTTPException(401, "GitHub sign-in required", headers={"Cache-Control": "no-store"})


def set_cookie(response, oauth: GitHubOAuth, name: str, value, age: int):
    response.set_cookie(name, signer.dumps(value, salt=name), max_age=age, secure=oauth.secure, httponly=True, samesite="lax")


@router.get("/github")
async def start_github_login(request: Request):
    oauth = request.app.state.oauth
    if oauth is None:
        raise HTTPException(503, "GitHub sign-in is unavailable")
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    query = urlencode({
        "client_id": oauth.client_id, "redirect_uri": oauth.callback, "state": state,
        "code_challenge": challenge, "code_challenge_method": "S256", "scope": "",
    })
    response = RedirectResponse(f"https://github.com/login/oauth/authorize?{query}", status_code=303,
                                headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    set_cookie(response, oauth, STATE_COOKIE, {"state": state, "verifier": verifier}, STATE_AGE)
    return response


async def github_user_id(oauth: GitHubOAuth, code: str, verifier: str):
    async with httpx.AsyncClient(timeout=10, headers={"Accept": "application/json"}, trust_env=False) as client:
        response = await client.post("https://github.com/login/oauth/access_token", data={
            "client_id": oauth.client_id, "client_secret": oauth.client_secret, "code": code,
            "redirect_uri": oauth.callback, "code_verifier": verifier,
        })
        response.raise_for_status()
        token = response.json().get("access_token")
        if not isinstance(token, str) or not token:
            return None
        user = await client.get("https://api.github.com/user", headers={"Authorization": f"Bearer {token}"})
        user.raise_for_status()
        return user.json().get("id")


@router.get("/github/callback")
async def github_callback(request: Request, code: str = "", state: str = ""):
    oauth = request.app.state.oauth
    pending = read_cookie(request, STATE_COOKIE, STATE_AGE)
    if oauth is None or not code or not state or not state.isascii() or not pending or not secrets.compare_digest(state, pending["state"]):
        raise HTTPException(400, "Invalid GitHub sign-in. Start again from CodeGuard.")
    try:
        user_id = await github_user_id(oauth, code, pending["verifier"])
    except (httpx.HTTPError, ValueError, AttributeError):
        raise HTTPException(502, "GitHub sign-in is temporarily unavailable") from None

    headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
    if user_id == oauth.allowed_id:
        response = RedirectResponse("/app", status_code=303, headers=headers)
        set_cookie(response, oauth, SESSION_COOKIE, user_id, SESSION_AGE)
    else:
        response = PlainTextResponse("Esta cuenta de GitHub no tiene acceso al panel de CodeGuard.", 403, headers=headers)
    response.delete_cookie(STATE_COOKIE, secure=oauth.secure, httponly=True, samesite="lax")
    return response


@router.post("/logout")
async def logout(request: Request):
    oauth = request.app.state.oauth
    if oauth is None or request.headers.get("origin") != oauth.origin:
        raise HTTPException(403, "Invalid origin")
    response = RedirectResponse("/", status_code=303, headers={"Cache-Control": "no-store"})
    response.delete_cookie(SESSION_COOKIE, secure=oauth.secure, httponly=True, samesite="lax")
    return response
