import json
import pathlib
from playwright.sync_api import sync_playwright

# **絶対パスを書かない。** リポジトリを移した瞬間に落ちる（2026-09-02 に実際に落ちた）
URL = (pathlib.Path(__file__).resolve().parents[2] / "index.html").as_uri()
API = "**/macros/s/**"

SLOTS = [
    {"slotId": "s1", "date": "2026-09-19", "time": "10:00"},
    {"slotId": "s2", "date": "2026-09-20", "time": "10:00"},
    {"slotId": "s3", "date": "2026-09-20", "time": "13:00"},
    {"slotId": "s4", "date": "2026-10-05", "time": "10:00"},
]

# **この検査は日付に縛られている。** 枠の日付・月ラベル「9月」・日のボタン「19」「20」が
# 本文のあちこちに直接書いてある。過ぎるとカレンダーが枠を出さなくなり、
# 「どこが壊れたのか分からない失敗」が一気に並ぶ。
# 先に1行で落として、直し方を名指しする（2026-09-02 に test_booking.js で実際に起きた）
import datetime as _dt
_oldest = min(_dt.date.fromisoformat(x["date"]) for x in SLOTS)
if _oldest <= _dt.date.today():
    raise SystemExit(chr(10).join([
        f"この検査の枠は {_oldest} 始まりで、もう過去です。",
        "SLOTS の日付を先の日付へ更新し、あわせて本文の「9月」「19」「20」も直してください。",
        "（枠が過去だとカレンダーに出ないので、以降の検査はすべて意味を失います）",
    ]))

passed = failed = 0


def check(label, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("  PASS  " + label)
    else:
        failed += 1
        print("  FAIL  " + label + ("  -> " + str(extra) if extra else ""))


def make_page(pw, availability=None, hold=None, fail_availability=False):
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 1000}, timezone_id="Asia/Tokyo")
    page = ctx.new_page()
    calls = []
    page.on("pageerror", lambda e: calls.append(("pageerror", str(e))))

    def handler(route, request):
        calls.append((request.method, request.url, request.post_data))
        if request.method == "GET":
            if fail_availability:
                route.fulfill(status=500, body="boom")
                return
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "slots": availability or []}))
        else:
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps(hold or {"ok": True, "code": "H7K3Q",
                                                   "date": "2026-09-20", "time": "13:00"}))

    page.route(API, handler)
    page.goto(URL)
    page.wait_for_timeout(700)
    return b, page, calls


with sync_playwright() as pw:
    print("\n=== 枠がある場合 ===")
    b, page, calls = make_page(pw, availability=SLOTS)
    check("availability を GET する", any(c[0] == "GET" for c in calls),
          [c[0] for c in calls])
    check("読み込み中の表示が消える", not page.is_visible("#calState"),
          page.inner_text("#calState"))
    check("月ラベルが9月", "9月" in page.inner_text("#month"), page.inner_text("#month"))
    enabled = page.eval_on_selector_all("#days button:not([disabled])", "e=>e.map(x=>x.textContent)")
    check("有効日は19と20だけ", enabled == ["19", "20"], enabled)
    check("10月があるので次の月へ進める", not page.eval_on_selector("#next", "e=>e.disabled"))

    page.click("#days button:not([disabled]) >> text='20'")
    page.wait_for_timeout(150)
    times = page.eval_on_selector_all("#timeSlots button", "e=>e.map(x=>x.textContent)")
    check("9/20 は 10:00 と 13:00", times == ["10:00", "13:00"], times)

    page.click("#timeSlots button >> nth=1")
    page.wait_for_timeout(150)
    check("CTA が押せる状態になる", "申し込む" in page.inner_text("#lineBooking"),
          page.inner_text("#lineBooking"))

    page.click("#lineBooking")
    page.wait_for_timeout(250)
    opts = page.eval_on_selector_all("#secondSlot option", "e=>e.map(x=>x.textContent)")
    check("第2希望から第1希望が除かれる",
          not any("9月20日" in o and "13:00" in o for o in opts), opts)

    page.fill("#customerName", "山田 花子")
    page.click("#submitBooking")
    page.wait_for_timeout(600)
    post = [c for c in calls if c[0] == "POST"]
    check("hold を POST する", len(post) == 1, [c[0] for c in calls])
    if post:
        body = post[0][2] or ""
        check("slotId を送る", "slotId=s3" in body, body)
        check("名前を送る", "name=" in body, body)
        check("冪等キーを送る", "idempotencyKey=k" in body, body)
        check("application/json で送っていない（プリフライト回避）",
              "action=hold" in body and body.startswith("action="), body[:40])
    check("結果パネルが出る", page.is_visible("#result"))
    res = page.inner_text("#result")
    check("受付番号が出る", "H7K3Q" in res, res[:120])
    check("確定していないと明示する", "確定していません" in res, res[:200])
    href = page.get_attribute("#result a.cta", "href")
    check("LINEのリンクに受付番号が入る", href and "H7K3Q" in href, (href or "")[:120])
    b.close()

    print("\n=== 枠が無い場合 ===")
    b, page, _ = make_page(pw, availability=[])
    check("枠なしとカレンダーの中に出る", "ありません" in page.inner_text("#calState"),
          page.inner_text("#calState"))
    check("状態表示の枠は空のまま", page.inner_text("#selection").strip() == "",
          page.inner_text("#selection"))
    check("CTA が無効", page.eval_on_selector("#lineBooking", "e=>e.disabled"))
    check("文言が変わる", "空き次第" in page.inner_text("#lineBooking"), page.inner_text("#lineBooking"))
    b.close()

    print("\n=== 取得に失敗した場合 ===")
    b, page, _ = make_page(pw, fail_availability=True)
    txt = page.inner_text("#calState")
    check("古い枠へ落とさない", "9月" not in txt and "確認できません" in txt, txt)
    check("CTA が無効", page.eval_on_selector("#lineBooking", "e=>e.disabled"))
    check("LINEへ誘導する", "LINE" in page.inner_text("#lineBooking"), page.inner_text("#lineBooking"))
    b.close()

    print("\n=== 枠が埋まっていた場合 ===")
    b, page, _ = make_page(pw, availability=SLOTS, hold={"ok": False, "error": "slot_taken"})
    page.click("#days button:not([disabled]) >> text='19'")
    page.wait_for_timeout(120)
    page.click("#timeSlots button >> nth=0")
    page.click("#lineBooking")
    page.wait_for_timeout(200)
    page.fill("#customerName", "テスト")
    page.click("#submitBooking")
    page.wait_for_timeout(600)
    check("埋まったことを伝える", "埋まって" in page.inner_text("#selection"),
          page.inner_text("#selection"))
    check("結果パネルは出さない", not page.is_visible("#result"))
    b.close()

    print("\n=== 開きっぱなしのカレンダーを最新にする ===")
    # **枠は他の人が埋める。** 開いた瞬間の空き状況を映したまま置き去りにしない。
    # タブに戻ったとき・戻るボタンで返ってきたときは、間隔を待たずに取り直す
    live = list(SLOTS)
    gets = []

    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 1000}, timezone_id="Asia/Tokyo")
    page = ctx.new_page()
    jserrs = []
    page.on("pageerror", lambda e: jserrs.append(str(e)))

    def live_handler(route, request):
        if request.method == "GET":
            gets.append(request.url)
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "slots": live}))
        else:
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "code": "H7K3Q",
                                           "date": "2026-09-20", "time": "13:00"}))

    page.route(API, live_handler)
    page.goto(URL)
    page.wait_for_timeout(700)
    n0 = len(gets)
    check("最初に1回だけ取る", n0 == 1, gets)

    # 選んでおいてから、その枠がサーバー側で埋まる
    page.click("#days button:not([disabled]) >> text='19'")
    page.wait_for_timeout(120)
    page.click("#timeSlots button >> nth=0")
    page.wait_for_timeout(120)
    check("選べている", "希望日時" in page.inner_text("#selection"), page.inner_text("#selection"))

    live = [s for s in SLOTS if s["slotId"] != "s1"]
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(700)
    check("**タブに戻ったら取り直す**", len(gets) > n0, gets)
    check("**埋まった日はカレンダーから消える**",
          page.eval_on_selector_all("#days button:not([disabled])",
                                    "e=>e.every(x=>x.textContent!=='19')"),
          page.eval_on_selector_all("#days button:not([disabled])", "e=>e.map(x=>x.textContent)"))
    check("**選んでいた枠が消えたら、選択も残さない**",
          "埋まりました" in page.inner_text("#selection"), page.inner_text("#selection"))

    # 取り直しに失敗しても、出ているものは壊さない
    n1 = len(gets)

    def dead_handler(route, request):
        if request.method == "GET":
            gets.append(request.url)
            route.abort()
        else:
            route.fulfill(status=200, content_type="application/json", body='{"ok":true}')

    page.unroute(API)
    page.route(API, dead_handler)
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(700)
    check("失敗しても取り直しには行く", len(gets) > n1, (n1, len(gets)))
    check("**裏での取り直しが失敗しても、出ているものを壊さない**",
          page.eval_on_selector_all("#days button:not([disabled])", "e=>e.length") > 0
          and not page.is_visible("#calState"),
          page.eval_on_selector_all("#days button:not([disabled])", "e=>e.length"))
    check("JS は落ちない", not jserrs, jserrs)
    b.close()

print(f"\n{passed} PASS / {failed} FAIL")
raise SystemExit(1 if failed else 0)
