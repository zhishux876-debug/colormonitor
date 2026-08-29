"""管理画面の見た目と操作を実際のブラウザで確かめる。

`adminPage_()` が返す HTML をモック経由で取り出し、fetch だけ差し替えて動かす。
**サーバ側のテスト（test_admin.js）は API の正しさしか見ない。**
カレンダーで日を選べるか、まとめて追加できるかは、ここでしか分からない。
"""
import json
import pathlib
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
API = "**/macros/s/MOCK/exec"

passed = failed = 0


def check(label, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("  PASS  " + label)
    else:
        failed += 1
        print("  FAIL  " + label + ("  -> " + str(extra) if extra else ""))


def admin_html() -> str:
    """モックの中で adminPage_() を呼び、HTML を取り出す。"""
    script = """
const fs=require('fs'),path=require('path'),vm=require('vm');
const mock=require('./gas_mock');
const DIR=path.join(__dirname,'..');
const ctx=vm.createContext(Object.assign({console,Date,Math,JSON,String,Number,Object,Array,isNaN},mock));
for(const f of ['Code.gs','Booking.gs','Admin.gs'])
  vm.runInContext(fs.readFileSync(path.join(DIR,f),'utf8'),ctx,{filename:f});
process.stdout.write(vm.runInContext('adminPage_().getContent()',ctx));
"""
    probe = HERE / "_dump_admin.js"
    probe.write_text(script, encoding="utf-8")
    try:
        out = subprocess.run(["node", str(probe)], capture_output=True, text=True,
                             encoding="utf-8", cwd=str(HERE))
        if out.returncode != 0:
            raise SystemExit("adminPage_ が落ちた:\n" + out.stderr[:1500])
        return out.stdout
    finally:
        probe.unlink(missing_ok=True)


# **画面は今月を開くので、データも今月にする。**
# 来月のデータを置くと、カレンダーには何も出ない（テスト側の取り違え）
import datetime
MONTH = datetime.date.today().strftime("%Y-%m")
SLOTS = [
    {"slotId": "s1", "date": MONTH + "-05", "time": "10:00", "state": "空き", "publish": "自動",
     "code": "", "name": "", "holdUntil": "", "expired": False, "shown": True, "version": 0},
    {"slotId": "s2", "date": MONTH + "-05", "time": "13:00", "state": "確定", "publish": "自動",
     "code": "H7K3Q", "name": "山田 花子", "holdUntil": "", "expired": False, "shown": False, "version": 1},
]

added_payloads = []

with tempfile.TemporaryDirectory() as tmp:
    page_file = pathlib.Path(tmp) / "admin.html"
    page_file.write_text(admin_html(), encoding="utf-8")

    with sync_playwright() as pw:
        b = pw.chromium.launch()
        ctx = b.new_context(viewport={"width": 390, "height": 900}, timezone_id="Asia/Tokyo")
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append("console:" + m.text) if m.type == "error" else None)

        LIST = {"ok": True, "month": MONTH, "publishAt": MONTH + "-01 09:00", "slots": SLOTS}
        calls = []

        def handler(route, request):
            body = request.post_data or ""
            calls.append(body.split("&")[0])
            if "action=adminAdd" in body:
                added_payloads.append(body)
                # **変更系は最新の一覧も返す。** 画面が読み直さずに済む
                route.fulfill(status=200, content_type="application/json",
                              body=json.dumps({"ok": True, "added": ["x"], "skipped": [],
                                               "list": LIST}))
                return
            route.fulfill(status=200, content_type="application/json", body=json.dumps(LIST))

        page.route(API, handler)
        page.goto(page_file.as_uri())
        page.wait_for_timeout(300)

        print("\n=== 入口 ===")
        check("最初は鍵の入力だけ", page.is_visible("#gate") and not page.is_visible("#app"))
        page.fill("#key", "secret")
        page.click("#enter")
        page.wait_for_timeout(500)
        check("鍵を入れると本体が出る", page.is_visible("#app") and not page.is_visible("#gate"))
        check("公開日の案内が出る", "サイトへ出ます" in page.inner_text("#publishNote"),
              page.inner_text("#publishNote"))

        print("\n=== カレンダー ===")
        cells = page.eval_on_selector_all("#days button", "e=>e.length")
        check("日付のボタンが並ぶ", cells >= 28, cells)
        marked = page.eval_on_selector_all("#days button.has", "e=>e.map(x=>x.textContent)")
        check("枠のある日に印が付く", len(marked) == 1 and "5" in marked[0], marked)
        booked = page.eval_on_selector_all("#days button.bk", "e=>e.length")
        check("予約のある日は別の印", booked == 1, booked)
        check("最初は何も選ばれていない",
              "日付を選んでください" in page.inner_text("#picked"), page.inner_text("#picked"))
        check("追加ボタンは押せない", page.eval_on_selector("#add", "e=>e.disabled"))

        print("\n=== 過ぎた日 ===")
        # **過ぎた日に枠を作っても意味がない。** 押せてしまうと、出ない枠が積み上がる
        import datetime as _dt
        _today = _dt.date.today().day
        past_off = page.eval_on_selector_all("#days button.past", "e=>e.every(x=>x.disabled)")
        n_past = page.eval_on_selector_all("#days button.past", "e=>e.length")
        check("過ぎた日は押せない", past_off and n_past == _today - 1, (n_past, _today))
        check("今日から先は押せる",
              page.eval_on_selector_all("#days button:not(.past)", "e=>e.every(x=>!x.disabled)"))

        _d1, _d2 = str(_today), str(_today + 1)

        print("\n=== 日付を選ぶ ===")
        page.click(f"#days button:not(.past) >> text='{_d1}'")
        page.click(f"#days button:not(.past) >> text='{_d2}'")
        page.wait_for_timeout(150)
        check("2日選べる", page.eval_on_selector_all("#days button[aria-pressed='true']", "e=>e.length") == 2)
        picked = page.inner_text("#picked")
        check("選んだ日が表示される", ("/" + _d1) in picked and ("/" + _d2) in picked, picked)
        label = page.inner_text("#add")
        check("**件数が出る（2日 × 2時間帯 = 4件）**",
              "2日" in label and "2つ" in label and "4件" in label, label)
        check("追加ボタンが押せる", not page.eval_on_selector("#add", "e=>e.disabled"))

        print("\n=== 時間帯 ===")
        on = page.eval_on_selector_all("#chips button[aria-pressed='true']", "e=>e.map(x=>x.textContent)")
        check("既定で 10:00 と 13:00", on == ["10:00", "13:00"], on)
        page.click("#chips button >> text='11:00'")
        page.wait_for_timeout(120)
        check("時間帯を足せる", "3つ" in page.inner_text("#add") and "6件" in page.inner_text("#add"),
              page.inner_text("#add"))
        page.click("#chips button >> text='10:00'")
        page.wait_for_timeout(120)
        check("時間帯を外せる", "2つ" in page.inner_text("#add"), page.inner_text("#add"))
        page.fill("#customTime", "16:30")
        page.click("#addChip")
        page.wait_for_timeout(150)
        chips = page.eval_on_selector_all("#chips button", "e=>e.map(x=>x.textContent)")
        check("好きな時間を足せる", "16:30" in chips, chips)

        print("\n=== まとめて追加 ===")
        page.click("#add")
        page.wait_for_timeout(600)
        check("adminAdd を送る", len(added_payloads) == 1, len(added_payloads))
        if added_payloads:
            body = added_payloads[0]
            from urllib.parse import parse_qs
            sent = json.loads(parse_qs(body)["slots"][0])
            check("**2日 × 3時間帯 = 6件をまとめて送る**", len(sent) == 6, len(sent))
            check("日付が2種類", len({s["date"] for s in sent}) == 2, sorted({s["date"] for s in sent}))
            check("時刻が3種類", len({s["time"] for s in sent}) == 3, sorted({s["time"] for s in sent}))
            check("公開の指定も送る", "publish=" in body)
        # 「変更 → 読み直し」の2往復をやめ、変更の応答に一覧を載せている
        check("**追加のあとに読み直さない（1往復）**",
              calls[-1] == "action=adminAdd", calls)
        check("**開くときも1往復（鍵の確認で取った一覧を使う）**",
              calls.count("action=adminList") == 1, calls)
        check("追加後は選択が消える",
              "日付を選んでください" in page.inner_text("#picked"), page.inner_text("#picked"))

        print("\n=== 一覧 ===")
        txt = page.inner_text("#list")
        check("日付ごとにまとまる", "月5日" in txt, txt[:80])
        check("予約者名が出る", "山田 花子" in txt and "H7K3Q" in txt, txt[:200])
        check("確定の枠には取消ボタン", "予約を取り消す" in txt)
        check("空きの枠には受付停止ボタン", "受付を止める" in txt)

        print("\n=== 他 ===")
        check("コンソールエラーなし", not errs, errs)
        w = page.evaluate("document.documentElement.scrollWidth")
        check("横スクロールしない（390px）", w <= 390, w)
        page.screenshot(path=str(HERE / "_admin-ui.png"), full_page=True)
        b.close()

print(f"\n{passed} PASS / {failed} FAIL")
raise SystemExit(1 if failed else 0)
