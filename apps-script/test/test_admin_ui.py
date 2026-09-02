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
        # **開いた直後に次の月を取っておく。** この画面の仕事はほとんど翌月分の入力で、
        # 「→」を押した瞬間に出したい。先読みは描画を待たせない（裏で走る）
        check("**開いた時点で次の月を先読みする**", calls.count("action=adminList") == 2, calls)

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
        # 開くとき: 表示する月で1回（鍵の確認で取った一覧をそのまま使う）＋
        # **次の月の先読みで1回。** 先読みは描画を待たせない（裏で走る）。
        # この画面の仕事はほとんど翌月分の入力なので、「→」を押した瞬間に出るようにする
        check("**開くときは2往復まで（表示1 ＋ 次の月の先読み1）**",
              calls.count("action=adminList") <= 2, calls)
        check("追加後は選択が消える",
              "日付を選んでください" in page.inner_text("#picked"), page.inner_text("#picked"))

        print("\n=== 一覧 ===")
        txt = page.inner_text("#list")
        check("日付ごとにまとまる", "月5日" in txt, txt[:80])
        check("予約者名が出る", "山田 花子" in txt and "H7K3Q" in txt, txt[:200])
        check("確定の枠には取消ボタン", "予約を取り消す" in txt)
        check("空きの枠には受付停止ボタン", "受付を止める" in txt)

        errs_online = list(errs)   # ここから先はわざと通信を切る

        print("\n=== 速さ（月の移動で待たせない） ===")
        # **押した瞬間に出ること。** 以前は往復が終わるまで真っ白だった。
        # 次の月は先読みしてあるので、応答を止めても中身が出ていなければならない
        slow = {"blocked": True}

        def slow_handler(route, request):
            body = request.post_data or ""
            calls.append(body.split("&")[0])
            if slow["blocked"]:
                # 応答を返さない＝ネットワークが遅い状態。ここで画面が空になったら負け
                route.abort()
                return
            handler(route, request)

        page.unroute(API)
        page.route(API, slow_handler)
        # まず通信ありで次の月を一度見る（覚えさせる）。変更のあとは他の月を捨てるので、
        # ここで温め直すのが実際の流れに近い
        slow["blocked"] = False
        page.click("#nextM")
        page.wait_for_timeout(400)
        page.click("#prevM")
        page.wait_for_timeout(400)

        slow["blocked"] = True
        before = page.inner_text("#label")
        page.click("#nextM")
        page.wait_for_timeout(120)
        check("次の月へ即座に切り替わる", page.inner_text("#label") != before,
              (before, page.inner_text("#label")))
        check("**一度見た月は、通信を止めても押した瞬間に中身が出る**",
              page.eval_on_selector_all("#days button", "e=>e.length") >= 28,
              page.eval_on_selector_all("#days button", "e=>e.length"))

        print("\n=== 鮮度（古いものを最新の顔で見せない） ===")
        page.click("#prevM")
        page.wait_for_timeout(400)
        fresh = page.inner_text("#fresh")
        check("いつ時点の表示かを出す", fresh.strip() != "", repr(fresh))
        check("**取り直せなかったら、そう言う**",
              "確認できていません" in fresh or "確認しています" in fresh, repr(fresh))

        slow["blocked"] = False
        n_before = calls.count("action=adminList")
        page.click("#reload")
        page.wait_for_timeout(500)
        check("手で最新にできる", calls.count("action=adminList") > n_before,
              (n_before, calls.count("action=adminList")))
        check("取り直せたら時刻だけになる",
              "確認できていません" not in page.inner_text("#fresh"), page.inner_text("#fresh"))

        # **戻ってきたら必ず取り直す。** 予約は施主が見ていないあいだに入る
        n_before = calls.count("action=adminList")
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(500)
        check("**タブに戻ったら取り直す**", calls.count("action=adminList") > n_before,
              (n_before, calls.count("action=adminList")))

        print("\n=== 他 ===")
        check("コンソールエラーなし", not errs_online, errs_online)
        # 通信を切ったあとの net::ERR_FAILED は仕込んだもの。
        # **それ以外が出ていたら、通信断で JS が落ちている**
        left = [e for e in errs if e not in errs_online and "Failed to load resource" not in e]
        check("**通信を切っても JS は落ちない**", not left, left)
        w = page.evaluate("document.documentElement.scrollWidth")
        check("横スクロールしない（390px）", w <= 390, w)
        page.screenshot(path=str(HERE / "_admin-ui.png"), full_page=True)
        b.close()

print(f"\n{passed} PASS / {failed} FAIL")
raise SystemExit(1 if failed else 0)
