"""テストプレイの画面の受け取り口。ゲームのキャンバス(toDataURL の PNG)を、手元に原寸で保存する。

  python lyric-homerun/tools/playtest-recv.py [保存先]   (既定: lyric-homerun/test/playtest/shots/)
  ページ側: fetch("http://127.0.0.1:8765/<名前>.png", {method: "POST", body: canvas.toDataURL("image/png")})(.jpg と .json も受け取る)

ブラウザの枠でスマホ幅を真似ると、スクリーンショットが縮小されて細部が判定できないため(ontology/process.yaml の
browser-screenshot-too-small-for-review)。localhost だけで待ち受ける。
"""
import base64
import http.server
import pathlib
import re
import sys

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[1] / "test" / "playtest" / "shots")
OUT.mkdir(parents=True, exist_ok=True)


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "POST")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        name = self.path.strip("/")
        if not re.fullmatch(r"[A-Za-z0-9_.\-]+\.(png|jpg|json)", name):
            self.send_response(400)
            self._cors()
            self.end_headers()
            return
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        if name.endswith(".json"):
            (OUT / name).write_text(body, encoding="utf-8")
        else:
            (OUT / name).write_bytes(base64.b64decode(body.split(",", 1)[1]))
        self.send_response(200)
        self._cors()
        self.end_headers()
        self.wfile.write(b"ok")


if __name__ == "__main__":
    print(f"saving to {OUT}  (http://127.0.0.1:8765/)")
    http.server.HTTPServer(("127.0.0.1", 8765), H).serve_forever()
