r"""ALL-IN-ONE.gs を Code.gs / Booking.gs / Reminder.gs から組み立てる。

貼るファイルが3つあると、**貼り忘れ・貼り間違いが必ず起きる**（2026-08-29 に実際に起きた）。
施主が触るのは1枚だけにする。

    .\.venv\Scripts\python.exe deploy-colormonitor\apps-script\build_allinone.py

**Calendar.gs は入れない。** 凍結中で、入れるとシートと食い違う空き枠を返す口が開く。
"""

import datetime
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
SOURCES = ["Code.gs", "Booking.gs", "Admin.gs", "Reminder.gs"]
OUT = HERE / "ALL-IN-ONE.gs"

HEAD = """/* ============================================================================
 * hikari hitoiro 予約システム ―― これ1枚で全部入り
 *
 * **このファイルだけを Apps Script に貼ってください。**
 * Code.gs / Booking.gs / Reminder.gs を1つにまとめたものです。
 * 貼る先は最初からある「コード.gs」1枚だけ。他のファイルは削除してください。
 * （Calendar.gs は凍結中なので、絶対に貼らない・残さない）
 *
 * 貼ったあとの手順は apps-script/DEPLOY.md を見てください。
 * 正しく入ったかは <WEBAPP_URL>?action=selftest で確かめられます。
 *
 * ※ このファイルは build_allinone.py が自動生成します。
 *    直接編集せず、元の Code.gs / Booking.gs / Reminder.gs を直してください。
 *    生成: %s
 * ==========================================================================*/

"""


def build() -> str:
    bar = "=" * 74
    parts = []
    for name in SOURCES:
        body = (HERE / name).read_text(encoding="utf-8").rstrip()
        parts.append("/* " + bar + "\n * " + name + "\n * " + bar + " */\n\n" + body)
    return HEAD % datetime.date.today().isoformat() + "\n\n\n".join(parts) + "\n"


def syntax_ok(source: str) -> bool:
    """node --check に掛ける。**.gs のままだと拡張子で弾かれる**ので .js に写す。"""
    with tempfile.TemporaryDirectory() as tmp:
        probe = pathlib.Path(tmp) / "probe.js"
        probe.write_text(source, encoding="utf-8")
        done = subprocess.run(["node", "--check", str(probe)], capture_output=True, text=True)
        if done.returncode != 0:
            print(done.stderr[:800], file=sys.stderr)
        return done.returncode == 0


if __name__ == "__main__":
    text = build()
    if not syntax_ok(text):
        print("FAIL: 構文エラー。ALL-IN-ONE.gs は更新しない", file=sys.stderr)
        raise SystemExit(1)
    OUT.write_text(text, encoding="utf-8")
    print(f"OK: {OUT.name} を書いた（{len(text)} bytes / {len(SOURCES)} ファイル）")
