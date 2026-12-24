"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createWin32Driver } = require("../src/win32");
const { captureDestinationBinding, compareDestinationBinding } = require("../src/destination-binding");

test("production Win32 driver exposes pointer recipient methods", () => {
  const driver = createWin32Driver();
  assert.equal(typeof driver.windowFromPoint, "function");
  assert.equal(typeof driver.getRootHwnd, "function");
  assert.equal(typeof driver.getForegroundHwnd, "function");
  const cursor = driver.getCursorPos();
  const hwnd = driver.windowFromPoint(cursor.x, cursor.y);
  assert.equal(typeof hwnd, "number");
  assert.notEqual(hwnd, 0);
  const root = driver.getRootHwnd(hwnd);
  assert.notEqual(root, 0);
});

test("shared AutomationId cannot hide a changed runtime identity", () => {
  const bound = captureDestinationBinding({
    appName: "Notepad",
    hwnd: 11,
    pid: 50,
    focus: { id: "edit1", automationId: "shared" },
  });
  assert.equal(bound.runtimeId, "edit1");
  const check = compareDestinationBinding(bound, {
    appName: "Notepad",
    hwnd: 11,
    pid: 50,
    focus: { id: "edit2", automationId: "shared" },
  });
  assert.equal(check.ok, false);
  assert.equal(check.error, "destination_element_mismatch");
});

test("real Python provider adapter records a model invocation against a local mock", () => {
  const py = path.resolve(__dirname, "..", "..", "brain", ".venv", "Scripts", "python.exe");
  const script = `
import asyncio, json
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading
from freefall.usage_telemetry import snapshot, reset
from freefall.providers import _http

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        body = json.dumps({"ok": True}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        return

httpd = HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
reset()
before = snapshot()
url = f"http://127.0.0.1:{httpd.server_address[1]}/messages"
asyncio.run(_http.post_json(url, headers={}, payload={"ping": True}, base_url=url))
after = snapshot()
httpd.shutdown()
print(json.dumps({"before": before, "after": after}))
`;
  const result = spawnSync(py, ["-c", script], {
    encoding: "utf8",
    cwd: path.resolve(__dirname, "..", "..", "brain"),
    env: { ...process.env, PYTHONPATH: path.resolve(__dirname, "..", "..", "brain", "src") },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout.trim().split("\n").pop());
  assert.equal(parsed.after.modelRequests, (parsed.before.modelRequests || 0) + 1);
});