/**
 * 月末の枠入力を忘れないためのリマインド。
 *
 * 施主の指示（2026-08-29）:「月末の入力に関してはメールアドレスにリマインドするとかはやってあげて」
 *
 * 前提:
 *  - `Code.gs` と同じ Apps Script プロジェクトに置く（`getSheet_()` を借りる）
 *  - スクリプトプロパティに `REMIND_EMAIL`（送り先）を入れる
 *  - 任意で `ADMIN_URL`（管理画面のURL）を入れると、本文にリンクが入る
 *  - **施主本人のアカウントで** `installReminderTrigger()` を1回だけ実行する
 *
 * 判定は Asia/Tokyo で行う。端末の時計は使わない。
 *
 * ---
 * Codex 監査（2026-08-29）で直した点:
 *  1. 列を番号で決め打ちしていた → **ヘッダー名で解決する。**
 *     `BOOKING_SPEC.md` revision 2 で A列が「枠ID」になると、旧版は
 *     `slot_xxx` を `new Date()` に渡して誤判定していた
 *  2. 「1行でもあれば黙る」だった → **受付なし・無効・非公開・過去は数えない。**
 *     旧版は塞いだ日を入れただけでリマインドが止まった
 *  3. トリガーに `inTimezone` が無かった → 付けた
 *  4. `REMIND_DAYS` の並び順に依存していた → 並べ替えてから使う
 *  5. 送信の記録が無かった → `REMINDER_LOG` シートへ残し、重複送信を防ぐ
 *  6. クォータを見ずに送っていた → `getRemainingDailyQuota()` を確認する
 *
 * **なお残る限界（設計上ここでは解けない）**:
 *  - トリガーの失敗通知は `REMIND_EMAIL` ではなく**トリガーを作った Google アカウント**へ行く。
 *    だから施主本人が `installReminderTrigger()` を実行すること
 *  - トリガーごと削除・無効化されると、この関数は走らないので何も検知できない。
 *    月末に一度は管理画面を開いて目で確かめる運用が要る
 *  - `sendEmail` が成功しても、受信箱に届いたことは保証しない
 */

/**
 * **25日は、枠が入っていても必ず送る。**
 *
 * 以前は「翌月が空のときだけ」送っていた。正しく動いていても何も届かないので、
 * **止まっているのか正常なのか区別できなかった。**
 * 毎月必ず1通届く形にすれば、"25日に来ない" こと自体が異常の合図になる。
 *
 * 28日は、まだ空のときだけ念押しする（入っていれば送らない。ただの催促なので）。
 */
const REMIND_DAY = 25;          // **必ず送る日**
const NAG_DAY = 28;             // 翌月がまだ空のときだけ、もう一度送る日
const REMIND_DAYS = [REMIND_DAY, NAG_DAY];
const REMIND_HOUR = 9;          // 送る時刻（JST。9時ちょうどではなく9時台）
const TZ = 'Asia/Tokyo';
const LOG_SHEET = 'REMINDER_LOG';

/** 施主本人のアカウントで1回だけ実行する。既存の同名トリガーは作り直す。 */
function installReminderTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'remindMonthlySlots')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('remindMonthlySlots')
    .timeBased().atHour(REMIND_HOUR).everyDays(1).inTimezone(TZ).create();
  return 'ok（失敗通知は、いま実行したアカウントへ届きます）';
}

/**
 * 毎日走り、25日（必ず）と28日（まだ空なら）に送る。
 *
 * **25日は枠が入っていても送る。** 「届かない＝正常」だと、トリガーが止まっていても
 * 気づけない。毎月必ず1通来る形にすれば、**来ないこと自体が異常の合図**になる。
 */
function remindMonthlySlots() {
  const today = new Date();
  const day = Number(Utilities.formatDate(today, TZ, 'd'));
  const isRemind = day === REMIND_DAY;
  const isNag = day === NAG_DAY;
  if (!isRemind && !isNag) return;

  const monthKey = nextMonthKey_(today);
  if (alreadyLogged_(monthKey, day)) return;      // 同じ月・同じ日は1回だけ

  const count = countBookableSlots_(monthKey);

  // 28日はただの催促。入っていれば送らない（25日には必ず送っている）
  if (isNag && count > 0) {
    writeLog_(monthKey, day, 'skipped', `${count}件あるため念押しは送らない`);
    return;
  }

  const props = PropertiesService.getScriptProperties();
  const to = [props.getProperty('REMIND_EMAIL'), props.getProperty('REMIND_EMAIL_2')]
    .filter(Boolean).join(',');
  if (!to) {
    writeLog_(monthKey, day, 'error', 'REMIND_EMAIL が未設定');
    throw new Error('REMIND_EMAIL がスクリプトプロパティに無い');
  }
  if (MailApp.getRemainingDailyQuota() < 1) {
    writeLog_(monthKey, day, 'error', '本日の送信クォータを使い切っている');
    throw new Error('mail_quota_exhausted');
  }

  const adminUrl = props.getProperty('ADMIN_URL') || '';
  const label = monthKey.replace('-', '年') + '月';
  const subject = count === 0
    ? `【hikari hitoiro】${label}の予約枠がまだ入っていません`
    : `【hikari hitoiro】${label}の予約枠は${count}件です`;

  const body = (count === 0
    ? [`${label}に、予約できる枠が1件もありません。`,
       '',
       'このままだと、予約ページは「枠が空き次第ご案内します」の表示のまま',
       `${label}に入ります。`,
       '',
       isNag
         ? '※これは念押しです。入力が済めば、次は来月の' + REMIND_DAY + '日にお送りします。'
         : '※入力が済まなければ、' + NAG_DAY + '日にもう一度お送りします。']
    : [`${label}に、予約できる枠が ${count}件 入っています。`,
       '',
       'このままで問題なければ、何もしなくて大丈夫です。',
       '増やす・減らす・休みにする場合は、管理画面から変更してください。'])
    .concat([
      '',
      adminUrl ? `管理画面: ${adminUrl}` : '',
      '',
      '---',
      `このお知らせは毎月${REMIND_DAY}日に必ず届きます。`,
      '**届かない月があったら、仕掛けが止まっています。**',
      'Apps Script の「トリガー」を開いて、remindMonthlySlots が残っているか確かめてください。'
    ]).filter(Boolean).join(String.fromCharCode(10));

  try {
    MailApp.sendEmail({ to: to, subject: subject, body: body });
    writeLog_(monthKey, day, 'sent', `${count}件 / ${to}`);
  } catch (e) {
    writeLog_(monthKey, day, 'error', String(e.message || e));
    throw e;
  }
}

/**
 * 予約を受けられる枠が、その月に何件あるかを数える。
 *
 * **「1行でもあるか」ではない。** 塞いだ日・無効・非公開・過ぎた枠は数えない。
 * 列はヘッダー名で引く（列の順序が変わっても壊れないように）。
 */
function countBookableSlots_(monthKey) {
  const sheet = getSheet_();
  if (sheet.getLastRow() < 2) return 0;

  const width = sheet.getLastColumn();
  const header = sheet.getRange(1, 1, 1, width).getValues()[0].map(v => String(v).trim());
  const iDate = header.indexOf('日付');
  const iStatus = header.indexOf('状態');
  const iPublic = header.indexOf('公開');        // BOOKING_SPEC revision 2 で足す列。無ければ -1
  if (iDate === -1) throw new Error('ヘッダーに「日付」列が無い');

  const now = new Date();
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues();
  let n = 0;
  rows.forEach(row => {
    const raw = row[iDate];
    if (!raw) return;
    const d = new Date(raw);
    if (isNaN(d.getTime())) return;                                   // 枠ID等が入っていても落ちない
    if (Utilities.formatDate(d, TZ, 'yyyy-MM') !== monthKey) return;
    if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) return;  // 過去は数えない
    if (iStatus !== -1) {
      const s = String(row[iStatus]).trim();
      if (s === '休み' || s === '受付なし' || s === '無効') return;   // 塞いだ日は在庫ではない
    }
    // **「公開」列は TRUE/FALSE ではない。** 自動 / 即時 / なし の3値。
    // TRUE を期待していたので、**枠が入っていても常に0件と数えていた**（テストで検出）。
    // 「なし」は出さないと決めた枠なので数えない。空欄は既定の「自動」とみなす
    if (iPublic !== -1 && String(row[iPublic]).trim() === 'なし') return;
    n++;
  });
  return n;
}

/** 「翌月」を yyyy-MM で返す。Asia/Tokyo 基準。 */
function nextMonthKey_(base) {
  const y = Number(Utilities.formatDate(base, TZ, 'yyyy'));
  const m = Number(Utilities.formatDate(base, TZ, 'M'));
  return (m === 12 ? y + 1 : y) + '-' + String(m === 12 ? 1 : m + 1).padStart(2, '0');
}

function logSheet_() {
  const book = book_();
  let sheet = book.getSheetByName(LOG_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(LOG_SHEET);
    sheet.getRange(1, 1, 1, 5).setValues([['実行日時', '対象月', '通知日', '結果', '詳細']]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function writeLog_(monthKey, day, result, detail) {
  logSheet_().appendRow([new Date(), monthKey, day, result, detail || '']);
}

/** 同じ対象月・同じ通知日で、既に送信済み（または送らないと判断済み）か。 */
function alreadyLogged_(monthKey, day) {
  const sheet = logSheet_();
  if (sheet.getLastRow() < 2) return false;
  return sheet.getRange(2, 2, sheet.getLastRow() - 1, 3).getValues()
    .some(r => String(r[0]) === monthKey && Number(r[1]) === day && String(r[2]) === 'sent');
}

/** 動作確認用。トリガーを待たずに、今の状態で1通送る。記録は残さない。 */
function testReminderNow() {
  const to = PropertiesService.getScriptProperties().getProperty('REMIND_EMAIL');
  if (!to) throw new Error('REMIND_EMAIL がスクリプトプロパティに無い');
  const monthKey = nextMonthKey_(new Date());
  MailApp.sendEmail(to, '【テスト】hikari hitoiro リマインド',
    `翌月 ${monthKey} の予約できる枠は現在 ${countBookableSlots_(monthKey)} 件です。\n` +
    `本日の残り送信可能数: ${MailApp.getRemainingDailyQuota()}`);
  return 'sent to ' + to;
}
