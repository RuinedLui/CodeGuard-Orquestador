import os
import socket
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from fastapi.testclient import TestClient

from fastapi_app import ROOT, app


class FastAPIIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        cls.enterClassContext(patch.dict(os.environ, {
            "GITHUB_OAUTH_CLIENT_ID": "test-client",
            "GITHUB_OAUTH_CLIENT_SECRET": "test-secret",
            "GITHUB_OAUTH_ALLOWED_ID": "123456",
            "CODEGUARD_PUBLIC_URL": "https://testserver",
            "CODEGUARD_REVIEW_TOKEN": "test-invitation-token-for-codeguard-review",
            "CODEGUARD_ENGINE_PORT": str(port),
            "WORKSPACE_ROOT": str(ROOT / "examples"),
            "STAGED_ROOT": str(scratch / "staged"),
            "REPORTS_DIR": str(scratch / "reports"),
            "GEMINI_API_KEY": "",
            "CBM_ENABLED": "false",
        }))
        cls.client = cls.enterClassContext(TestClient(app, base_url="https://testserver", follow_redirects=False))

    def setUp(self):
        self.client.cookies.clear()

    def start_login(self):
        response = self.client.get("/auth/github")
        self.assertEqual(response.status_code, 303)
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertIn("Secure", response.headers["set-cookie"])
        query = parse_qs(urlsplit(response.headers["location"]).query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        return query["state"][0]

    def authenticate(self, user_id=123456):
        state = self.start_login()
        with patch("web_auth.github_user_id", return_value=user_id) as github:
            response = self.client.get("/auth/github/callback", params={"code": "mock-code", "state": state})
            github.assert_awaited_once()
        return response

    def test_health_and_access_control(self):
        self.assertEqual(self.client.get("/healthz").json(), {"status": "ok"})
        self.assertIn("Demo pública", self.client.get("/").text)
        self.assertIn("0 hallazgos", self.client.get("/?resultado=true").text)
        self.assertEqual(self.client.get("/app").headers["location"], "/")
        for path in ("/api/projects", "/api/health"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 401)
        self.assertEqual(self.client.post("/api/runs", json={"dryRun": True}).status_code, 401)
        self.assertEqual(self.authenticate().headers["location"], "/app")
        self.assertEqual(self.client.get("/app").status_code, 200)
        self.assertEqual(self.client.get("/api/health").json()["agents"], 4)
        self.assertEqual(self.client.post("/auth/logout", headers={"Origin": "https://testserver"}).status_code, 303)
        self.assertEqual(self.client.get("/api/health").status_code, 401)

    def test_unapproved_account_and_invalid_state(self):
        self.start_login()
        with patch("web_auth.github_user_id") as github:
            invalid = self.client.get("/auth/github/callback", params={"code": "mock-code", "state": "wrong"})
            self.assertEqual(invalid.status_code, 400)
            github.assert_not_awaited()
        self.assertEqual(self.authenticate(user_id=654321).status_code, 403)
        self.assertEqual(self.client.get("/api/projects").status_code, 401)

    def test_review_invitation_grants_panel_access_without_github(self):
        self.assertEqual(self.client.get("/auth/review").status_code, 200)
        headers = {"Authorization": "Bearer test-invitation-token-for-codeguard-review"}
        self.assertEqual(self.client.post("/auth/review", headers=headers).status_code, 403)
        self.assertEqual(self.client.post("/auth/review", headers={"Origin": "https://testserver"}).status_code, 403)
        headers["Origin"] = "https://testserver"
        with patch.object(app.state, "oauth", None):
            redeemed = self.client.post("/auth/review", headers=headers)
            self.assertEqual(redeemed.status_code, 204)
            self.assertIn("Secure", redeemed.headers["set-cookie"])
            self.assertEqual(self.client.get("/app").status_code, 200)
            self.assertEqual(self.client.get("/api/projects").status_code, 200)
        self.assertEqual(self.client.post("/auth/logout", headers=headers).status_code, 303)
        self.assertEqual(self.client.get("/api/projects").status_code, 401)

    def test_cross_origin_write_is_rejected(self):
        self.authenticate()
        response = self.client.post("/api/runs", headers={"Origin": "https://other.example"})
        self.assertEqual(response.status_code, 403)

    def test_folder_upload_through_fastapi(self):
        self.authenticate()
        created = self.client.post("/api/projects", json={"name": "test-folder"})
        self.assertEqual(created.status_code, 201, created.text)
        path = "/api/projects/" + created.json()["id"]
        batch = self.client.post(
            f"{path}/files",
            json={"files": [{"path": "src/index.ts", "content": "export const value = 42;"}]},
        )
        self.assertEqual(batch.status_code, 200, batch.text)
        self.assertEqual(batch.json()["accepted"], 1)
        self.assertEqual(self.client.post(f"{path}/complete").status_code, 200)
        self.assertEqual(self.client.delete(path).status_code, 200)

    def test_dry_run_with_sse_and_report(self):
        self.authenticate()
        response = self.client.post(
            "/api/runs", headers={"Origin": "https://testserver"},
            json={"project": "demo-project", "dryRun": True},
        )
        self.assertEqual(response.status_code, 202, response.text)
        run = response.json()
        with self.client.stream("GET", run["events"]) as stream:
            self.assertEqual(stream.status_code, 200)
            self.assertIn("text/event-stream", stream.headers["content-type"])
            self.assertIn("data: ", stream.read().decode())
        result = self.client.get(run["result"]).json()
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["report"]["findings"], [])
