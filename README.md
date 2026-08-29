# colormonitor

hikari hitoiro の16タイプパーソナルカラー診断・モニター募集用予約サイトです。

## 現在の予約仕様

- 予約可能枠は `index.html` の `SLOTS` に直接書いてある。**ここに無い日時は選べない。**
- 現在の枠: 9/19 10:00 ／ 9/20 10:00・13:00 ／ 9/21 10:00・13:00 ／ 9/22 10:00・13:00 ／ 9/28 10:00 ／ 9/30 10:00（いずれも2026年）
- 過ぎた日付は自動で落ちる。全枠が過去になると「枠が空き次第ご案内します」に切り替わる。
- 選んだ日時は公式LINEのメッセージ本文へ流し込む。**予約確定ではなく希望日時。**
- **埋まった枠は手で `SLOTS` から消す。** 自動で締め切る仕組みはまだ無い（`CALENDAR_TODO.md`）。

## 連絡先

- Instagram: https://www.instagram.com/hikari_hitoiro/ （@hikari_hitoiro）
- LINE公式アカウント: @830btynr

## 今後の同期

`index.html` の `SLOTS` を、Apps Script（`apps-script/`）が返す空き枠応答へ置き換える構成。
運用・設定の未決事項は `CALENDAR_TODO.md` にある。
