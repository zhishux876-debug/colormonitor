# DESIGN.md — hikari hitoiro 予約サイトの意匠の正本

**この文書が意匠の正本です。** `index.html` と食い違ったら、**直すのは実装の側**。
意匠を変えたいときは、先にこの文書を書き換え、`design_spec_lint.py` を通してから実装する。

- revision: 1
- status: 施主承認待ち（公開判断は人間）
- owner: lp-factory（このディレクトリの所有者。触る前に確認する）
- updated: 2026-08-30
- brief: briefs/colormonitor.md
- canonical: yes
- 配信先（正）: **https://nirareba0.github.io/hitoiro/**（GitHub Pages）
- 対象: `index.html` ＋ `assets/`（写真2点。**画像を持つので単一HTMLでは完結しない**。
  配置の前に `assets/MANIFEST.json` を読む）
- 文言の正本: `briefs/colormonitor.md`（確定コピー17件。`verify.py --fixed` で機械照合）
- 方向: `design-directions.md` の `chic-muted`（くすんだ暖色＋明朝の見出し）
- 参照: [`references/salon-diagnosis.md`](../references/salon-diagnosis.md)

> **この案件は `output/` の外にある。** 予約の仕組み（Apps Script）と公開リポジトリが
> 一体になっているため。その代わり `--canonical-audit` や `--duplicate-audit` の
> 走査対象から外れている（`output/*/DESIGN.md` を見る作り）。
> **移すかどうかは人間の判断。** §9 に書いた。

---

## 1. 一行で言うと

**白に近い生成りの地に、明朝の見出しと、色のついたカレンダー。**
写真は2枚しかないので、**余白と級数で持たせ、色は「商材そのもの」としてだけ出す。**

## 2. トークン（実測値）

| 変数 | 値 | 役割 |
| :--- | :--- | :--- |
| `--ink` | `#34302e` | 文字・CTAの地・選択中の日 |
| `--muted` | `#706965` | 補助文・曜日・注記 |
| `--paper` | `#fbf8f4` | 地 |
| `--rose` | `#c67b83` | 差し色。ラベル・矢印・番号・フォーカスリング |
| `--peach` | `#eab49d` | ヒーローの光（オーロラ） |
| `--lilac` | `#b5a3c8` | 同上 |
| `--sage` | `#a9b6a0` | 同上 |
| `--line` | `rgba(52,48,46,.16)` | 罫線・枠 |

**差し色は `--rose` ひとつ。** peach / lilac / sage はヒーローの光と最上部の帯にしか使わない
（4色を等価に並べると、パーソナルカラーの16タイプと誤読される）。

## 3. 書体

- 見出し: **Noto Serif JP**（明朝）
- 本文: **Zen Kaku Gothic New**

> **業界の標準から意図的に外している。** `references/salon-diagnosis.md` で調べた
> サロン7サイトは**すべてゴシック主体**だった。明朝は差別化の手として選んでいる。
> 変えるなら、その判断ごと変えること。

## 4. 骨格（この順）

```
hero → menu（診断当日の流れ）→ booking（希望日時を選ぶ）→ location → contact → footer
```

- **ヒーローに写真を敷かない**（I-3）
- menu と booking は2カラム。狭い画面では1カラムに落とす

## 5. 部品の規則

- **CTAのタップ領域は 44px 以上**、本文コントラスト比 4.5:1 以上
- 見出しの改行は `<span style="display:inline-block">` で句ごとに制御する
- アニメーションは `transform` と `opacity` だけ。`prefers-reduced-motion` で停止
- カレンダーの空き日は**塗り**で示す。枠線だけでは押せることが伝わらない

## 6. 不変条件

施主の指示と、実測で分かった制約。**出どころ付きで残す。**

| # | 不変条件 | 出どころ |
| :--- | :--- | :--- |
| I-1 | **予約は「仮予約 → 施主がメールのリンクで承認 → 確定」。** サイトの送信だけでは確定しない | 施主 2026-08-29 |
| I-2 | **枠は Apps Script の `availability` から取る。直書きしない。** 取得に失敗しても古い枠へ落とさない | 実装判断・`BOOKING_SPEC.md` §0.8 |
| I-3 | **写真を横長ヒーローに敷かない。** 手持ちの2枚はどちらも縦長で、敷くと左右が切れる | `assets/MANIFEST.json` |
| I-4 | **SNSは ID の文字列を出さず、アイコンと名前で見せる。** 予約が主目的なので LINE を先に置く | 施主 2026-08-30 |
| I-5 | **翌月分は毎月28日9:00に自動公開。** 公開はフラグではなく計算で決める | 施主 2026-08-29 |
| I-6 | **有料SaaSを使わない。** 予約の仕組みは Apps Script ＋ スプレッドシートで自作する | 施主 2026-08-29 |
| I-7 | **Googleカレンダー連携は凍結。** 正本はスプレッドシートだけ | 施主 2026-08-29 |

## 7. 外部依存

単一HTMLだが、**実行時に3つの外部と通信する。** これは想定通り。

| 先 | 用途 | 無いとどうなるか |
| :--- | :--- | :--- |
| `script.google.com` | 空き枠の取得・仮予約（`fetch`） | 枠が出ない。**古い枠へは落とさない** |
| `maps.google.com` | 韮崎市の地図（`iframe`） | 地図が消える |
| `fonts.googleapis.com` | Webフォント | 既定書体になる |

CSPを付けて配信する場合、`connect-src` と `frame-src` を開けないと**どちらも黙って失敗する**
（`scripts/publish_target.py` が自動判定する）。

## 8. 公開範囲

**公開するのは `index.html` と `admin/index.html` と `assets/` だけ。**
以前はリポジトリ全体が配信され、設計メモ・Apps Script のソース・導入手順
（施主のメールアドレスとスプレッドシートのURLを含む）が読める状態だった。
`.github/workflows/pages.yml` が対象を明示的に列挙し、想定外が混ざれば CI で落とす。
`assets/MANIFEST.json` は制作用の記録なので配らない。

## 9. 未決（人間の判断待ち）

- [ ] **この案件を `output/colormonitor/` へ移すか。** いまは `deploy-colormonitor/` にあり、
      `--canonical-audit` / `--duplicate-audit` の走査対象外
- [ ] 明朝の見出しを維持するか（§3。業界標準はゴシック）
- [ ] 写真の利用許諾（`briefs/colormonitor.md` の TODO が未クローズ。**手だけで顔は写っていない**）

<!-- spec:begin -->
```spec
# ---- この正本が支配するファイル ----
target index.html
require-spec-meta
invariant-coverage

# ---- トークン ----
token --ink #34302e
token --muted #706965
token --paper #fbf8f4
token --rose #c67b83
token --line rgba(52,48,46,.16)

# ---- 書体（ゴシック単体へ寄せない。§3 の判断） ----
font Noto Serif JP
font Zen Kaku Gothic New

# ---- 骨格（この順） ----
order .hero .menu #booking .location .contact .foot

# ---- 必須の部品 ----
require-selector .calendar-card
require-selector .days
require-selector .sns-list
require-selector .result

# ---- I-1: 送信だけでは確定しない、と読者に伝える ----
require-raw 予約はまだ確定していません

# ---- I-2: 枠はAPIから取る。直書きした痕跡（旧SLOTS定数）を禁じる ----
require-raw action=availability
forbid-regex const\s+SLOTS\s*=

# ---- I-4: SNSはIDを出さない。アイコン＋名前で見せる ----
require-count class="ic" 4
forbid-regex @hikari_hitoiro
forbid-regex @830btynr

# ---- I-3: 写真をヒーローの背景に敷かない ----
forbid-regex class="hero"[^>]*background-image

# ---- I-5: 公開日は計算で決める（翌月分は前月28日9:00）。**照合なし** ----
# 判定は Apps Script 側（publishAtFor_）にあり、index.html からは見えない

# ---- I-6: 有料SaaSを使わない。**照合なし** ----
# 予約の呼び先が script.google.com であることは require-raw action=availability で間接的に見る

# ---- I-7: Googleカレンダー連携は凍結。**照合なし** ----
# calendarAvailability を呼んでいないことだけ見る
forbid-regex calendarAvailability

# ---- 事故の再発防止（過去に実際に起きたもの） ----
# ストレージAPIは禁止（CLAUDE.md 技術要件）
forbid-regex localStorage
forbid-regex sessionStorage
```
<!-- spec:end -->
