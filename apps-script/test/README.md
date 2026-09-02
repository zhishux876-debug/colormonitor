# Apps Script のテスト

Apps Script はデプロイしないと動かないため、**Google の API を模した最小のモック**を用意して
Node で `Booking.gs` / `Code.gs` を読み込み、挙動を確かめる。

```powershell
node apps-script/test/test_booking.js      # 43件
node apps-script/test/test_admin.js        # 46件
node apps-script/test/test_reminder.js     # 15件
```

**ブラウザで実際に動かす分**もある（Playwright。工房の `.venv` を使う）。
モックの中で `adminPage_()` を呼んで HTML を取り出し、`fetch` だけ差し替えて動かす。

```powershell
~/lp-factory/.venv/Scripts/python.exe apps-script/test/test_admin_ui.py   # 41件
~/lp-factory/.venv/Scripts/python.exe apps-script/test/test_lp.py         # 34件
```

`gas_mock.js` が `SpreadsheetApp` / `PropertiesService` / `LockService` / `MailApp` /
`Utilities.formatDate` / `ContentService` / `HtmlService` / `ScriptApp` を偽装する。
シートはメモリ上の二次元配列。

## ここで捕まえた本物の欠陥（2026-08-29）

- **期限切れの仮予約が、掃除トリガーが走るまでLPから消えたままだった。**
  `publicSlots_` が `状態 === 空き` だけを見ていたため。実際は空いている枠が出てこない。
  → 読み取り時に期限切れを空き扱いにする（lazy expiry）よう修正

## 何を確かめているか

- 未公開・過去の枠がLPに出ないこと。**公開APIが個人情報を返さないこと**
- 仮予約が作れ、施主へ受付番号と承認リンク入りのメールが飛ぶこと
- 埋まった枠が二重に取れないこと
- **同じ冪等キーの再送で予約もメールも増えないこと**
- **`reviewPage_`（GET）が状態を変えないこと** … メールの先読み対策の要
- 確認ページが外部リソースを読まず、`no-referrer` を持つこと
- 承認で確定になり、**再読込したときに「無効」ではなく「確定済み」と出ること**
- 却下で空きに戻り、そのトークンが使えなくなること
- **期限切れの仮予約を承認できないこと**（遅れて届いたLINEでの誤承認を防ぐ）
- 掃除が確定済みの枠を壊さないこと
- 予約履歴が残ること
- **予約列のあるシートへの一括保存を拒否すること**（`saveSlots_` の全消しから守る）

### 速さと鮮度（2026-09-02。`BOOKING_SPEC.md` §7.4）

- **1操作でシートを何回読むか。** `test_admin.js` が上限2回で縛る。
  縛らないと、あとから足した処理で静かに戻る
- **月の移動で待たせないこと。** `test_admin_ui.py` が通信を止めた状態で
  「一度見た月は押した瞬間に出る」ことを確かめる
- **いつ時点の表示かを名乗ること。** 取り直せなかったらそう言うこと
- **タブに戻ったら取り直すこと**（管理画面・公開LPの両方）
- **裏での取り直しが失敗しても、出ているものを壊さないこと**
- **選んでいた枠が消えたら、選択を残さないこと**（LP）

## モックの限界

これは Apps Script の**振る舞いの模造**であって、本物ではない。次は確かめられない。

- `LockService` が実際に同時実行を止めるか
- `MailApp` が実際に届くか、迷惑メールに入らないか
- `HtmlService` の実際の描画とヘッダ
- ウェブアプリのデプロイ設定（実行ユーザー・アクセス権）
- スプレッドシートの型変換（日付セルの扱いはモックの方が素直）
- **Apps Script の往復そのものの遅さ。** 数えているのはシートを触る回数で、
  1回あたりの実時間ではない。**回数が減れば速くなる、までしか言えない**

**デプロイ後に、実機で1度は通しで試すこと。**
