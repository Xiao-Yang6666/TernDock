"""Exercise the distributed executable against disposable data. No model or desktop required."""
import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile

version = json.loads(pathlib.Path("package.json").read_text(encoding="utf-8"))["version"]
exe = pathlib.Path(sys.argv[1]).resolve(strict=True)
with tempfile.TemporaryDirectory() as directory:
    db = pathlib.Path(directory) / "workspace.sqlite"
    connection = sqlite3.connect(db)
    connection.execute("CREATE TABLE chats(id TEXT PRIMARY KEY)")
    connection.close()
    requests = [
        {"jsonrpc": "2.0", "id": i, "method": method, "params": {}}
        for i, method in enumerate(["initialize", "tools/list", "ping"], 1)
    ]
    data = "".join(json.dumps(req) + "\n" for req in requests).encode()
    result = subprocess.run([str(exe), "--mcp", str(db), "smoke"], input=data,
                            capture_output=True, timeout=30, check=False)
    if result.returncode:
        raise RuntimeError((result.returncode, result.stderr.decode(errors="replace")))
    init, tools, ping = [json.loads(line)["result"] for line in result.stdout.splitlines()]
    assert init["serverInfo"] == {"name": "terndock", "version": version}
    assert ping == {}
    assert {tool["name"] for tool in tools["tools"]} >= {
        "terndock_list_tasks", "terndock_ask_question", "terndock_update_task", "terndock_questions"
    }
    print("PASS packaged MCP", version, exe.name)
