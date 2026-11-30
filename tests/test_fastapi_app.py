import os
import secrets
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from fastapi_app import ROOT, app


class FastAPIIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        password = secrets.token_urlsafe(24)
        scratch = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        cls.enterClassContext(patch.dict(os.environ, {
            "CODEGUARD_WEB_PASSWORD": password,
            "CODEGUARD_ENGINE_PORT": str(port),
            "WORKSPACE_ROOT": str(ROOT / "examples"),
            "STAGED_ROOT": str(scratch / "staged"),
            "REPORTS_DIR": str(scratch / "reports"),
            "GEMINI_API_KEY": "",
            "CBM_ENABLED": "false",
        }))
        cls.client = cls.enterClassContext(TestClient(app))
        cls.auth = ("codeguard", password)

    def test_health_and_access_control(self):
        self.assertEqual(self.client.get("/healthz").json(), {"status": "ok"})
        for path in ("/", "/api/projects", "/api/health"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 401)
                self.assertIn("Basic", response.headers["www-authenticate"])

        self.assertEqual(self.client.get("/", auth=("codeguard", "wrong")).status_code, 401)
        self.assertEqual(self.client.get("/", auth=self.auth).status_code, 200)
        self.assertEqual(self.client.get("/api/health", auth=self.auth).json()["agents"], 4)

    def test_cross_origin_write_is_rejected(self):
        response = self.client.post("/api/runs", auth=self.auth, headers={"Origin": "https://other.example"})
        self.assertEqual(response.status_code, 403)

    def test_folder_upload_through_fastapi(self):
        created = self.client.post("/api/projects", auth=self.auth, json={"name": "test-folder"})
        self.assertEqual(created.status_code, 201, created.text)
        path = "/api/projects/" + created.json()["id"]
        batch = self.client.post(
            f"{path}/files", auth=self.auth,
            json={"files": [{"path": "src/index.ts", "content": "export const value = 42;"}]},
        )
        self.assertEqual(batch.status_code, 200, batch.text)
        self.assertEqual(batch.json()["accepted"], 1)
        self.assertEqual(self.client.post(f"{path}/complete", auth=self.auth).status_code, 200)
        self.assertEqual(self.client.delete(path, auth=self.auth).status_code, 200)

    def test_dry_run_with_sse_and_report(self):
        response = self.client.post(
            "/api/runs", auth=self.auth, headers={"Origin": "http://testserver"},
            json={"project": "demo-project", "dryRun": True},
        )
        self.assertEqual(response.status_code, 202, response.text)
        run = response.json()
        with self.client.stream("GET", run["events"], auth=self.auth) as stream:
            self.assertEqual(stream.status_code, 200)
            self.assertIn("text/event-stream", stream.headers["content-type"])
            self.assertIn("data: ", stream.read().decode())
        result = self.client.get(run["result"], auth=self.auth).json()
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["report"]["findings"], [])
