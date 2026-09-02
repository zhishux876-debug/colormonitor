# colormonitor

hikari hitoiro の16タイプパーソナルカラー診断・モニター募集用の予約サイト。

- 公開: <https://nirareba0.github.io/hitoiro/>
- 予約枠の正本: Google スプレッドシート（`apps-script/DEPLOY.md` に記載）
- 要件と設計の正本: `BOOKING_SPEC.md`

## 予約の流れ

```
利用者: サイトで日時と名前を入れて申し込む
   ↓  Apps Script がロックの中で枠を確保し、仮予約にする（既定24時間）
   ↓  施主へ承認メール ── 受付番号・名前・日時・承認リンク
利用者: 公式LINEへ、同じ受付番号のメッセージを送る
   ↓
施主:  LINEとメールを見比べ、メールのリンクから承認 → **枠が閉まる**
```

- **LINEが来なければ承認しない。** 放置すれば期限切れで自動的に空きへ戻る（施主の操作は不要）
- 承認は GET では成立しない。リンクは確認ページを出すだけで、ボタンの POST でだけ状態が変わる

## 枠の公開

- 枠はいつ入れてもよく、**公開日時が来たら自動で出る**（既定: 毎月28日9:00に翌月分）
- 公開はフラグではなく**計算**で決まるので、トリガーが止まっても公開日はずれない
- 枠ごとに `公開` 列で上書きできる … `自動`（既定）／`即時`／`なし`

## このリポジトリの中身

| | |
| :--- | :--- |
| `index.html` | 予約ページ。**これだけが公開される** |
| `admin/index.html` | 管理画面への**中継だけ**。実体は Apps Script が返す `?action=admin` |
| `apps-script/` | Apps Script のソース。`ALL-IN-ONE.gs` が貼る用の1枚 |
| `apps-script/test/` | Node で動かすテスト（104件） |
| `BOOKING_SPEC.md` | 要件・設計・決定の正本 |
| `CALENDAR_TODO.md` | 運用の未決事項 |

**公開されるのは `index.html` だけ。** 以前はリポジトリ全体が配信されており、
管理画面・設計メモ・導入手順（メールアドレスとスプレッドシートのURLを含む）が
そのまま読める状態だった。`.github/workflows/pages.yml` が公開対象を明示的に列挙し、
想定外のファイルが混ざったら CI で落とす。

## 外部依存

単一HTMLだが、**実行時に2つの外部と通信する。**

- `script.google.com` … 空き枠の取得と仮予約の作成（`fetch`）
- `maps.google.com` … 韮崎市の地図（`iframe`）

CSP を付けて配信する場合、`connect-src` と `frame-src` を開けないと
**どちらも黙って失敗する**（`scripts/publish_target.py` が自動で判定する）。

## テスト

このリポジトリの中で（依存なし。Node だけ）:

```powershell
node apps-script/test/test_booking.js     # 予約・承認・却下・期限切れ
node apps-script/test/test_admin.js       # 管理画面。**シートへの往復回数の上限もここ**
node apps-script/test/test_reminder.js    # 月末リマインド
```

意匠と表示の検査は工房（`lp-factory`）側の道具を使う。**このリポジトリは
工房の外にあるので、パスを渡す**:

```powershell
cd ~/lp-factory
.venv/Scripts/python.exe scripts/verify.py ~/deploy-colormonitor/index.html --fixed briefs/colormonitor.md
.venv/Scripts/python.exe scripts/design_spec_lint.py ~/deploy-colormonitor/index.html
```

## 管理画面

実体は Apps Script が返す（`apps-script/Admin.gs`）。`admin/index.html` はそこへ送るだけの中継。

- **月の移動で待たせない。** 一度見た月は覚えていて、押した瞬間に出す
- **覚えた分をそのまま信じない。** 画面に「いつ時点の一覧か」を出し、裏で必ず取り直す
- **タブに戻ったら必ず取り直す**（フォーカス・60秒ごとにも）。
  予約は施主が見ていないあいだに入る
- 更新は `version` を照合する。ずれていれば `stale` で拒否して読み直す

契約は `BOOKING_SPEC.md` §7.2 / §7.4。往復回数の上限は `apps-script/test/test_admin.js` が縛る。

## まだできていないこと

- `Code.gs` の `saveSlots_` が全消し保存のまま（いまは予約列を検出すると拒否する）
- 管理キーは開くたびに入力する。**Apps Script のサンドボックスは
  オリジン（`*.googleusercontent.com` の副ドメイン）が入れ替わるので、
  ブラウザに覚えさせても当てにならない。** そもそもストレージAPIは使わない方針
