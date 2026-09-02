/* ============================================================================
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
 *    生成: 2026-09-02
 * ==========================================================================*/

/* ==========================================================================
 * Code.gs
 * ========================================================================== */

/**
 * 予約枠の正本にするスプレッドシート。
 * 施主から受領（2026-08-29）: https://docs.google.com/spreadsheets/d/1Vo5iNkR4cWRV0NOeWKl7aKHwpkzNkeUdlIV9gEv3EK0/
 *
 * **スプレッドシートの「拡張機能 → Apps Script」から作った場合はこのIDは使われない**
 * （`book_()` が先に `getActiveSpreadsheet()` を返す）。
 * 別プロジェクトとして作ったときの繋ぎ先として残してある。
 */
const SPREADSHEET_ID = '1Vo5iNkR4cWRV0NOeWKl7aKHwpkzNkeUdlIV9gEv3EK0';
const SHEET_NAME = '予約枠';

/**
 * 貼ったコードの版。**`?action=selftest` に出る。**
 *
 * 「貼ったのに変わらない」が何度も起きた（貼り忘れ・再デプロイ忘れ・
 * 別プロジェクト）。どれも HTTP からは同じに見えるので、版を名乗らせる。
 * **コードを直したらここを上げる。**
 */
const BUILD = '2026-09-02a';

const HEADERS = ['日付', '時間', '状態', '更新日時'];
const ALLOWED_STATUS = ['予約可能', '仮押さえ', '予約済み', '休み'];

/**
 * 対象のスプレッドシートを返す。
 *
 * **スプレッドシートに紐づいたスクリプト（拡張機能 → Apps Script）なら、それ自身を使う。**
 * ID を書き換えなくてよく、`openById` に要る追加の権限も要らない。
 * 別プロジェクトとして作った場合だけ `SPREADSHEET_ID` へ落ちる。
 */
function book_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  if (!SPREADSHEET_ID) throw new Error('SPREADSHEET_ID が空');
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

/**
 * 入口。**まず `Booking.gs` に渡し、担当外なら（null が返る）ここで処理する。**
 *
 * `availability` は Booking.gs 側が持つ（枠ID を返し、公開日時を見る新しい仕様）。
 * ここに残っている `readSlots_` は旧4列の管理画面用。
 */
function doGet(e) {
  const handled = (typeof handleBookingGet_ === 'function') ? handleBookingGet_(e) : null;
  if (handled) return handled;
  const admin = (typeof handleAdminGet_ === 'function') ? handleAdminGet_(e) : null;
  if (admin) return admin;
  const action = String((e && e.parameter && e.parameter.action) || 'availability');
  // calendarAvailability は凍結中（BOOKING_SPEC.md §1）。Calendar.gs を追加しない限り呼べない
  if (action === 'calendarAvailability' && typeof readCalendarSlots_ === 'function') {
    return json_({ ok: true, slots: readCalendarSlots_() });
  }
  if (action === 'adminSlots') {
    if (!verifyKey_(e && e.parameter && e.parameter.key)) return json_({ ok: false, error: 'unauthorized' });
    return json_({ ok: true, slots: readSlots_() });
  }
  if (action === 'selftest') return json_(selfTest_());
  return json_({ ok: false, error: 'unsupported_action' });
}

/**
 * 導入が正しく済んでいるかを外から確かめるための自己診断。
 *
 * **秘密は返さない。** 設定してあるかどうか（true/false）だけで、値そのものは出さない。
 * メールアドレスも管理キーもトークンも返さない。
 *
 * これがあるのは、施主が非エンジニアで、**貼り忘れ・消し忘れ・再デプロイ忘れが
 * HTTP からは区別できない**ため（2026-08-29、Calendar.gs の消し忘れで実際に詰まった）。
 */
function selfTest_() {
  const has = name => {
    try { return typeof this[name] === 'function' || eval('typeof ' + name) === 'function'; }
    catch (e) { return false; }
  };
  const props = PropertiesService.getScriptProperties();
  const set = k => Boolean(props.getProperty(k));

  let sheetInfo = { name: SHEET_NAME, exists: false, headers: [], rows: 0 };
  try {
    const sheet = book_().getSheetByName(SHEET_NAME);
    if (sheet) {
      const width = Math.max(sheet.getLastColumn(), 1);
      sheetInfo = {
        name: SHEET_NAME,
        exists: true,
        headers: sheet.getRange(1, 1, 1, width).getValues()[0].map(v => String(v).trim()).filter(Boolean),
        rows: Math.max(sheet.getLastRow() - 1, 0)
      };
    }
  } catch (err) { sheetInfo.error = String(err.message || err); }

  let triggers = [];
  try { triggers = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction()); }
  catch (err) { triggers = ['(取得できない: ' + String(err.message || err) + ')']; }

  const expected = (typeof SLOT_HEADERS !== 'undefined') ? SLOT_HEADERS : [];
  return {
    ok: true,
    build: (typeof BUILD !== 'undefined') ? BUILD : '(古い版。BUILD が無い)',
    now: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm') + ' JST',
    modules: {
      Booking: has('createHold_'),
      Reminder: has('remindMonthlySlots'),
      Admin: has('adminPage_'),
      Calendar: has('readCalendarSlots_'),          // **true なら消し忘れ**
      timeOfFix: has('timeOf_')                     // 時刻セルの型ゆれ対応が入っているか
    },
    config: {
      WEBAPP_URL: set('WEBAPP_URL'),
      REMIND_EMAIL: set('REMIND_EMAIL'),
      REMIND_EMAIL_2: set('REMIND_EMAIL_2'),
      ADMIN_KEY: set('ADMIN_KEY'),
      HOLD_HOURS: props.getProperty('HOLD_HOURS'),
      PUBLISH_DAY: props.getProperty('PUBLISH_DAY'),
      PUBLISH_HOUR: props.getProperty('PUBLISH_HOUR')
    },
    sheet: sheetInfo,
    headersOk: expected.length > 0 && sheetInfo.headers.join('|') === expected.join('|'),
    triggers: triggers,
    // **リマインドは「翌月が空のときだけ」送るので、正しくても何も起きないのが正常。**
    // 動いているのか止まっているのか外から分からないので、判定結果そのものを出す
    reminder: (function () {
      try {
        if (typeof countBookableSlots_ !== 'function') return { installed: false };
        const key = nextMonthKey_(new Date());
        const n = countBookableSlots_(key);
        return {
          installed: true,
          nextMonth: key,
          bookable: n,
          alwaysSendOn: (typeof REMIND_DAY !== 'undefined') ? REMIND_DAY : null,
          nagOn: (typeof NAG_DAY !== 'undefined') ? NAG_DAY : null,
          nagWouldSend: n === 0
        };
      } catch (e) { return { installed: true, error: String(e.message || e) }; }
    })(),
    mailQuotaLeft: (function () { try { return MailApp.getRemainingDailyQuota(); } catch (e) { return null; } })()
  };
}

function doPost(e) {
  try {
    const handled = (typeof handleBookingPost_ === 'function') ? handleBookingPost_(e) : null;
    if (handled) return handled;                 // hold / decide は管理キー不要（トークンで守る）
    const admin = (typeof handleAdminPost_ === 'function') ? handleAdminPost_(e) : null;
    if (admin) return admin;                     // admin* は中で管理キーを検証する

    const p = e.parameter || {};
    if (!verifyKey_(p.key)) return json_({ ok: false, error: 'unauthorized' });
    if (p.action === 'save') {
      const slots = JSON.parse(p.slots || '[]');
      saveSlots_(slots);
      return json_({ ok: true, slots: readSlots_() });
    }
    return json_({ ok: false, error: 'unsupported_action' });
  } catch (error) {
    return json_({ ok: false, error: String(error.message || error) });
  }
}

function setup() {
  const sheet = getSheet_();
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  sheet.setFrozenRows(1);
  sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd');
  sheet.getRange('D:D').setNumberFormat('yyyy-mm-dd hh:mm');
  sheet.autoResizeColumns(1, HEADERS.length);
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(ALLOWED_STATUS, true).build();
  sheet.getRange(2, 3, Math.max(sheet.getMaxRows() - 1, 1), 1).setDataValidation(rule);
}

function getSheet_() {
  const book = book_();
  return book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
}

function readSlots_() {
  const sheet = getSheet_();
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues()
    .filter(row => row[0] && row[1] && ALLOWED_STATUS.includes(String(row[2])))
    .map(row => ({
      date: Utilities.formatDate(new Date(row[0]), 'Asia/Tokyo', 'yyyy-MM-dd'),
      time: String(row[1]),
      status: String(row[2])
    }));
}

/**
 * ⚠ **この関数はシートを全消ししてから全行を書き直す。**
 *
 * `Booking.gs` の新しい列（枠ID・予約ID・保持期限・予約者名…）が入ったシートに対して
 * これを走らせると、**その時点の仮予約と確定が消える。**
 * 差分更新に書き換えるまでは、新しい列を検出したら実行を拒否する
 * （`BOOKING_SPEC.md` §7.3。Codex 監査 2026-08-29）。
 */
function saveSlots_(slots) {
  const head = getSheet_().getRange(1, 1, 1, Math.max(getSheet_().getLastColumn(), 1))
    .getValues()[0].map(v => String(v).trim());
  if (head.indexOf('枠ID') !== -1 || head.indexOf('予約ID') !== -1) {
    throw new Error('refused_destructive_save: 予約列のあるシートを一括保存で上書きしない');
  }
  if (!Array.isArray(slots) || slots.length > 200) throw new Error('invalid_slots');
  const rows = slots.map(slot => {
    const date = String(slot.date || '');
    const time = String(slot.time || '').trim();
    const status = String(slot.status || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time) || !ALLOWED_STATUS.includes(status)) throw new Error('invalid_slot');
    return [new Date(`${date}T00:00:00+09:00`), time, status, new Date()];
  });
  const sheet = getSheet_();
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, 4).setValues(rows);
  setup();
}

function verifyKey_(candidate) {
  const expected = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  return expected && String(candidate) === expected;
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}


/* ==========================================================================
 * Booking.gs
 * ========================================================================== */

/**
 * 予約の本体。仮予約 → メールのリンクで承認 → 確定。
 *
 * 施主の設計（2026-08-29・原文）:
 *   「予約した段階でシステムからめーるを飛ばす。メールを送った時点で仮予約、
 *     そのリンクから承認を押したら予約枠が閉まる。ユーザーは公式LINEにメッセージが送られるだけ。
 *     管理者はLINEへの返信と、メールを確認して承認を押す」
 *
 * ---
 * 設計の要点（`BOOKING_SPEC.md` §0.8）
 *
 * 1. **承認は GET では成立させない。**
 *    メールのリンクを踏むと出るのは「内容を見せるだけの確認ページ」で、
 *    そこのボタンを押して初めて POST が飛ぶ。
 *    Gmail・Outlook・セキュリティスキャナがリンクを先読みすることがあるため、
 *    GET で状態を変えると**施主が押していないのに承認が成立し得る。**
 *
 * 2. **保持期限は「施主が承認を返すまでの時間」。**
 *    利用者がLINEを送る時間ではないので、12〜24時間が妥当な長さになる。
 *    放棄された仮予約に対して施主は**何もしなくてよい**（無視すれば期限切れで戻る）。
 *
 * 3. **状態を変える処理はすべて同じ ScriptLock の中で行う。**
 *    read / check / write を分けると、間に別のリクエストが入る。
 *
 * 4. **トークンで状態を変えられるのは1回だけ。**
 *    承認後もトークンは行に残す（消すと、再読込のときに「無効なリンク」と出てしまう）。
 *    状態が「確定」なので二度目の承認は通らず、再読込では「確定済みです」と出る。
 *    却下・期限切れのときは行ごと空きに戻すので、トークンも消える。
 *
 * ---
 * シートの列（1行 = 1枠）。**列は番号ではなくヘッダー名で引く。**
 *
 *   枠ID | 日付 | 時刻 | 状態 | 公開 | 予約ID | 表示番号 | 保持期限 | 予約者名 | 承認トークン | version | 更新日時
 *
 *   状態: 空き / 仮予約 / 確定 / 受付なし / 無効
 *   公開: 自動（決まった日時に自動で出る） / 即時（すぐ出す） / なし（出さない）
 *
 * スクリプトプロパティ:
 *   REMIND_EMAIL   … 施主のメール（承認メールの宛先も兼ねる）
 *   WEBAPP_URL     … このウェブアプリの /exec URL（メール本文のリンクに使う）
 *   HOLD_HOURS     … 保持期限。既定 24
 *   PUBLISH_DAY    … 翌月分を公開する日。既定 28
 *   PUBLISH_HOUR   … 公開する時刻。既定 9
 *   LINE_URL       … 公式LINEのURL（利用者向け画面の案内に使う）
 */

const SLOT_HEADERS = ['枠ID', '日付', '時刻', '状態', '公開', '予約ID', '表示番号',
                      '保持期限', '予約者名', '承認トークン', 'version', '更新日時'];
const ST = { open: '空き', hold: '仮予約', booked: '確定', closed: '受付なし', void: '無効' };
const PUB = { auto: '自動', now: '即時', never: 'なし' };
const B_TZ = 'Asia/Tokyo';

function prop_(key, fallback) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  return v === null || v === '' ? fallback : v;
}

/**
 * このウェブアプリ自身の URL。**承認リンクの土台。**
 *
 * `WEBAPP_URL` が入っていればそれを使い、無ければ自分で調べる。
 * 手で貼る手間と、貼り間違い・古いURLを貼ったままにする事故を減らすため。
 *
 * **ただしプロパティを優先する。** エディタから実行したときの
 * `getUrl()` は `/dev`（本人しか開けないURL）を返すことがあり、
 * それがメールに載ると施主以外は開けない。確実にしたいならプロパティを入れる。
 */
function webappUrl_() {
  const set = prop_('WEBAPP_URL', '');
  if (set) return set;
  try {
    const url = ScriptApp.getService().getUrl();
    return url || '';
  } catch (e) {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * ルーティング。Code.gs の doGet / doPost からここへ渡す
 * ------------------------------------------------------------------ */

function handleBookingGet_(e) {
  const action = String((e && e.parameter && e.parameter.action) || '');
  if (action === 'availability') return jsonOut_({ ok: true, slots: publicSlots_() });
  if (action === 'review') return reviewPage_(String(e.parameter.token || ''));
  return null;   // 自分の担当外。Code.gs 側で処理する
}

function handleBookingPost_(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  if (action === 'hold') return jsonOut_(createHold_(p));
  if (action === 'decide') return decidePage_(String(p.token || ''), String(p.decision || ''));
  return null;
}

/* ------------------------------------------------------------------ *
 * 公開する枠（匿名で読める。個人情報は返さない）
 * ------------------------------------------------------------------ */

/**
 * LPに出す枠。**日付・時刻・枠IDだけ**を返す。
 * 名前も表示番号も予約IDも返さない。
 */
function publicSlots_() {
  const now = new Date();
  return readSlots_B().filter(s => {
    // **期限切れの仮予約は「空き」として見せる**（lazy expiry）。
    // シートの書き戻しを待つと、掃除トリガーが止まっているあいだ
    // 実際は空いている枠がLPから消えたままになる（テストで検出）。
    const free = s['状態'] === ST.open || (s['状態'] === ST.hold && expired_(s));
    if (!free) return false;
    if (startOf_(s) <= now) return false;                 // 過ぎた枠は出さない
    const pub = String(s['公開'] || PUB.auto);
    if (pub === PUB.never) return false;
    if (pub === PUB.now) return true;
    return now >= publishAtFor_(s['日付']);               // 自動: 公開日時を過ぎたら出す
  }).map(s => ({
    slotId: s['枠ID'],
    date: fmtDate_(s['日付']),
    time: timeOf_(s)
  })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/**
 * その日付の枠が「いつ公開されるか」。
 *
 * **前月の PUBLISH_DAY の PUBLISH_HOUR。** 例: 10月分は 9/28 9:00 に出る。
 * トリガーで公開フラグを立てるのではなく**計算で決める**ので、
 * トリガーが止まっても公開はずれない（冪等）。
 */
function publishAtFor_(dateValue) {
  const d = new Date(dateValue);
  const day = Number(prop_('PUBLISH_DAY', 28));
  const hour = Number(prop_('PUBLISH_HOUR', 9));
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const lastOfPrev = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();
  return new Date(prev.getFullYear(), prev.getMonth(), Math.min(day, lastOfPrev), hour, 0, 0);
}

/** LPに出す「次の公開日時」。案内文に使う。 */
function nextPublishNotice_() {
  const now = new Date();
  const day = Number(prop_('PUBLISH_DAY', 28));
  const hour = Number(prop_('PUBLISH_HOUR', 9));
  let at = new Date(now.getFullYear(), now.getMonth(), day, hour, 0, 0);
  if (at <= now) at = new Date(now.getFullYear(), now.getMonth() + 1, day, hour, 0, 0);
  return {
    publishAt: Utilities.formatDate(at, B_TZ, 'yyyy-MM-dd HH:mm'),
    forMonth: Utilities.formatDate(new Date(at.getFullYear(), at.getMonth() + 1, 1), B_TZ, 'yyyy-MM')
  };
}

/* ------------------------------------------------------------------ *
 * 仮予約を作る（匿名。LPから呼ばれる）
 * ------------------------------------------------------------------ */

function createHold_(p) {
  const slotId = String(p.slotId || '');
  const name = String(p.name || '').trim();
  const idem = String(p.idempotencyKey || '');
  const note = String(p.note || '').slice(0, 200);
  if (!slotId || !name) return { ok: false, error: 'missing_fields' };
  if (name.length > 40) return { ok: false, error: 'name_too_long' };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, error: 'busy' };
  }

  try {
    // 同じ冪等キーで既に作ってあれば、同じ結果を返す（再送・戻る・2タブ対策）
    const prior = findByIdempotency_(idem);
    if (prior) {
      return { ok: true, code: prior['表示番号'], date: fmtDate_(prior['日付']),
               time: timeOf_(prior), reused: true };
    }

    const found = findSlot_(slotId);
    if (!found) return { ok: false, error: 'slot_not_found' };
    const slot = found.slot;

    // 期限切れの仮予約は、この場で空き扱いにする（読み取り任せにしない）
    if (slot['状態'] === ST.hold && expired_(slot)) releaseRow_(found, '期限切れ');

    if (slot['状態'] !== ST.open) return { ok: false, error: 'slot_taken' };
    if (startOf_(slot) <= new Date()) return { ok: false, error: 'slot_past' };
    if (!isPublished_(slot)) return { ok: false, error: 'slot_not_published' };

    const hours = Number(prop_('HOLD_HOURS', 24));
    const bookingId = 'bk_' + randomHex_(16);
    const token = randomHex_(24);
    const code = displayCode_();
    const until = new Date(Date.now() + hours * 3600 * 1000);

    writeRow_(found, {
      '状態': ST.hold,
      '予約ID': bookingId,
      '表示番号': code,
      '保持期限': until,
      '予約者名': name,
      '承認トークン': token
    }, idem);

    // **枠はもう確保済み。** ここでメールが失敗しても、利用者には成功を返す。
    // 失敗を理由にエラーを返すと、枠は埋まったのに「失敗した」と伝えることになる（Codex 指摘）。
    let mailed = true;
    try {
      notifyOwner_(slot, code, name, until, token, note);
    } catch (mailErr) {
      mailed = false;
      logBooking_(Object.assign({}, slot, { '予約ID': bookingId, '表示番号': code, '予約者名': name }),
                  ST.open, ST.hold, '通知メールの送信に失敗: ' + String(mailErr.message || mailErr));
    }
    return { ok: true, code: code, date: fmtDate_(slot['日付']), time: timeOf_(slot),
             holdUntil: Utilities.formatDate(until, B_TZ, 'yyyy-MM-dd HH:mm'),
             ownerNotified: mailed };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 施主へ承認メールを送る。
 *
 * **本文にLINEと突き合わせるのに必要なものを全部入れる。**
 * 表示番号・名前・日時。管理画面を開かずに照合できるようにするのが目的。
 */
function notifyOwner_(slot, code, name, until, token, note) {
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) throw new Error('REMIND_EMAIL がスクリプトプロパティに無い');
  const base = webappUrl_();
  const link = base ? base + '?action=review&token=' + encodeURIComponent(token) : '(WEBAPP_URL 未設定)';
  const when = fmtHuman_(slot);

  MailApp.sendEmail({
    to: to,
    subject: `【仮予約 ${code}】${when}　${name} 様`,
    body: [
      'サイトから仮予約が入りました。**まだ枠は閉まっていません。**',
      '',
      `　受付番号：${code}`,
      `　お名前　：${name} 様`,
      `　日時　　：${when}`,
      note ? `　ご要望　：${note}` : '',
      `　保持期限：${Utilities.formatDate(until, B_TZ, 'M月d日 HH:mm')} まで`,
      '',
      '───────────────',
      '公式LINEに、同じ受付番号のメッセージが届いているか確かめてください。',
      '届いていたら、下のリンクから承認してください。枠が閉まります。',
      '',
      link,
      '',
      '───────────────',
      'LINEにメッセージが来ていない場合は、**何もしなくて構いません。**',
      '保持期限を過ぎると、枠は自動的に空きへ戻ります。',
      '',
      'リンクを開いても、その場では確定しません。',
      '内容を確認する画面が出るので、そこで「承認する」を押してください。'
    ].filter(Boolean).join('\n')
  });
}

/* ------------------------------------------------------------------ *
 * 承認・却下（メールのリンク → 確認ページ → POST）
 * ------------------------------------------------------------------ */

/**
 * メールのリンクを踏むと出る画面。**読むだけ。ここでは何も変えない。**
 *
 * Gmail・Outlook・セキュリティスキャナがリンクを先読みすることがあるため、
 * GET で確定させると**施主が押していないのに承認が成立する。**
 */
function reviewPage_(token) {
  const found = token ? findByToken_(token) : null;
  if (!found) return page_('リンクが無効です',
    '<p>このリンクは使えません。管理画面で状態を確かめてください。</p>', '');

  const state = classify_(found.slot);
  if (state.kind !== 'ready') return page_(state.title, state.body, '');

  const slot = found.slot;
  const url = webappUrl_();
  const form =
    '<form method="post" action="' + esc_(url) + '">' +
    '<input type="hidden" name="action" value="decide">' +
    '<input type="hidden" name="token" value="' + esc_(token) + '">' +
    '<button type="submit" name="decision" value="approve" class="ok">この予約を確定する</button>' +
    '<button type="submit" name="decision" value="decline" class="no">却下する（枠を空きに戻す）</button>' +
    '</form>';

  return page_('仮予約の確認',
    `<dl><dt>受付番号</dt><dd><b>${esc_(slot['表示番号'])}</b></dd>` +
    `<dt>お名前</dt><dd>${esc_(slot['予約者名'])} 様</dd>` +
    `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd>` +
    `<dt>保持期限</dt><dd>${esc_(Utilities.formatDate(new Date(slot['保持期限']), B_TZ, 'M月d日 HH:mm'))} まで</dd></dl>` +
    '<p>公式LINEに<b>同じ受付番号</b>のメッセージが届いているか確かめてから押してください。' +
    '届いていなければ、<b>何もしなくて構いません。</b>期限を過ぎれば自動で空きに戻ります。</p>',
    form);
}

/**
 * その行がいま何なのかを区別する。
 *
 * **「承認できません」の一言で済ませない**（Codex 指摘）。
 * 施主が次に何をすればよいかは、状態ごとに違う。
 */
function classify_(slot) {
  const state = String(slot['状態']);
  if (state === ST.booked) {
    return { kind: 'booked', title: 'この予約は確定済みです',
      body: `<dl><dt>受付番号</dt><dd>${esc_(slot['表示番号'])}</dd>` +
            `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd></dl>` +
            '<p>すでに承認されています。重ねて操作する必要はありません。</p>' };
  }
  if (state === ST.open) {
    return { kind: 'gone', title: 'この申込はもうありません',
      body: '<p>却下されたか、保持期限を過ぎて空きに戻っています。' +
            '同じ方をお通しするなら、もう一度申し込んでいただくか、管理画面から枠を確保してください。</p>' };
  }
  if (state === ST.closed || state === ST.void) {
    return { kind: 'closed', title: 'この枠は受付を止めています',
      body: `<p>現在の状態: ${esc_(state)}</p>` };
  }
  if (state !== ST.hold) {
    return { kind: 'other', title: 'この仮予約はもうありません',
      body: `<p>現在の状態: ${esc_(state)}</p>` };
  }
  if (expired_(slot)) {
    return { kind: 'expired', title: '保持期限を過ぎています',
      body: '<p>この枠は空きへ戻ります。<b>期限切れの申込を後から確定させることはしません。</b>' +
            '同じ方をお通しするなら、もう一度申し込んでいただいてください。</p>' };
  }
  return { kind: 'ready', title: '', body: '' };
}

/** 実際に状態を変えるのはここだけ。POST でしか来ない。 */
function decidePage_(token, decision) {
  if (decision !== 'approve' && decision !== 'decline') {
    return page_('操作が不明です', '', '');
  }
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return page_('混み合っています', '<p>しばらく置いてから、もう一度リンクを開いてください。</p>', '');
  }

  try {
    const found = token ? findByToken_(token) : null;
    if (!found) return page_('リンクが無効です',
      '<p>このリンクは使えません。管理画面で状態を確かめてください。</p>', '');

    // **ロックの中で状態をもう一度見る。** 確認ページを開いてから押すまでの間に変わり得る
    const state = classify_(found.slot);
    if (state.kind === 'expired') {
      releaseRow_(found, '保持期限切れ');
      return page_(state.title, state.body, '');
    }
    // 承認後に再読込されると同じ POST がもう一度飛ぶ。**「無効」ではなく「確定済み」と出す**
    if (state.kind !== 'ready') return page_(state.title, state.body, '');

    const slot = found.slot;
    if (decision === 'approve') {
      // **トークンは消さずに残す。** 状態が「確定」なので再実行はできないが、
      // 再読込したときに「確定済みです」と正しく出せる（消すと「無効なリンク」になる）
      writeRow_(found, { '状態': ST.booked, '保持期限': '' }, '');
      logBooking_(slot, ST.hold, ST.booked, 'メールのリンクから承認');
      return page_('確定しました',
        `<dl><dt>受付番号</dt><dd><b>${esc_(slot['表示番号'])}</b></dd>` +
        `<dt>お名前</dt><dd>${esc_(slot['予約者名'])} 様</dd>` +
        `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd></dl>` +
        '<p>枠を閉めました。LINEでのご返信をお願いします。</p>', '');
    }

    releaseRow_(found, 'メールのリンクから却下');
    return page_('却下しました',
      '<p>この枠は空きへ戻しました。お断りの連絡はLINEからお願いします。</p>', '');
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * シート操作。**列はヘッダー名で引く**
 * ------------------------------------------------------------------ */

function bookingSheet_() {
  const book = book_();
  let sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = book.insertSheet(SHEET_NAME);
  const head = sheet.getRange(1, 1, 1, SLOT_HEADERS.length).getValues()[0].map(v => String(v).trim());
  if (head.join('|') !== SLOT_HEADERS.join('|')) {
    sheet.getRange(1, 1, 1, SLOT_HEADERS.length).setValues([SLOT_HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function headerIndex_(sheet) {
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v).trim());
  const idx = {};
  head.forEach((h, i) => { if (h) idx[h] = i; });
  return idx;
}

function readSlots_B() {
  const sheet = bookingSheet_();
  if (sheet.getLastRow() < 2) return [];
  const idx = headerIndex_(sheet);
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  return rows.map(r => {
    const o = {};
    Object.keys(idx).forEach(h => { o[h] = r[idx[h]]; });
    return o;
  }).filter(o => o['日付'] && o['時刻']);
}

/**
 * 枠シートを**1回の読み取りで丸ごと**持ち帰る。
 *
 * これまでは1つの操作のあいだに `readSlots_B` / `findSlot_` / `headerIndex_` が
 * それぞれ別々にシートを読んでいた。管理画面の「取消」は**シートを4回読んでいた。**
 * スプレッドシートへの往復は1回ごとに体感できる長さがあるので、
 * 読むのは操作の入口で1回だけにして、あとはこの表を回す。
 *
 * **溜め込まない。** 返すのはその場のスナップショットで、次の操作では読み直す。
 * グローバルに持つと、テストのように同じ文脈で何度も呼ぶ場面や、
 * シートを直接触る処理と食い違う。**引数で渡す。**
 *
 * 書き込み（`writeRow_`）は持ち帰った行をその場で書き戻すので、
 * **同じ操作の中なら読み直さなくても最新になる。**
 */
function slotTable_() {
  const sheet = bookingSheet_();
  const lastRow = sheet.getLastRow();
  const width = Math.max(sheet.getLastColumn(), SLOT_HEADERS.length);
  const all = lastRow < 1 ? [] : sheet.getRange(1, 1, lastRow, width).getValues();
  const idx = {};
  (all[0] || []).forEach((h, i) => { const name = String(h).trim(); if (name) idx[name] = i; });
  return { sheet: sheet, idx: idx, width: width, rows: all.slice(1) };
}

/** 表の1行を、ヘッダー名で引ける形にする。 */
function rowObject_(t, raw) {
  const o = {};
  Object.keys(t.idx).forEach(h => { o[h] = raw[t.idx[h]]; });
  return o;
}

/**
 * 表から枠を探す。**`findSlot_` と同じ形を返す**ので `writeRow_` にそのまま渡せる。
 * `slot` は呼ぶたびに行から作り直すので、書き込んだ直後に呼べば新しい version が入る。
 */
function findInTable_(t, slotId) {
  const col = t.idx['枠ID'];
  if (col === undefined) return null;
  for (let i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i][col]) === String(slotId)) {
      return { sheet: t.sheet, idx: t.idx, row: i + 2,
               slot: rowObject_(t, t.rows[i]), raw: t.rows[i] };
    }
  }
  return null;
}

/** 表の中身を枠の一覧にする。**`readSlots_B()` と同じ形。** */
function tableSlots_(t) {
  return t.rows.map(r => rowObject_(t, r)).filter(o => o['日付'] && o['時刻']);
}

function findSlot_(slotId) { return findBy_(o => String(o['枠ID']) === slotId); }
function findByToken_(token) { return findBy_(o => o['承認トークン'] && String(o['承認トークン']) === token); }
function findByIdempotency_(key) {
  if (!key) return null;
  const cached = PropertiesService.getScriptProperties().getProperty('idem_' + key);
  if (!cached) return null;
  const found = findSlot_(cached);
  return found ? found.slot : null;
}

function findBy_(pred) {
  const sheet = bookingSheet_();
  if (sheet.getLastRow() < 2) return null;
  const idx = headerIndex_(sheet);
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  for (let i = 0; i < rows.length; i++) {
    const o = {};
    Object.keys(idx).forEach(h => { o[h] = rows[i][idx[h]]; });
    // raw も返す。**writeRow_ が行を読み直さずに1回の書き込みで済ませるため**
    if (pred(o)) return { sheet: sheet, idx: idx, row: i + 2, slot: o, raw: rows[i] };
  }
  return null;
}

/**
 * 1行を部分更新する。version を +1 し、更新日時を打つ。
 *
 * **セルごとに setValue を呼ばない。** 以前は項目の数だけ（最大8回）
 * スプレッドシートへ往復しており、それが管理画面の重さの主因だった。
 * 行まるごとを1回の setValues で書く。
 */
function writeRow_(found, patch, idemKey) {
  const { sheet, idx, row, slot } = found;
  const width = Object.keys(idx).length;
  // findBy_ が持ち帰った行を使う。無ければ（呼び出し元が用意しなければ）読む
  const values = (found.raw ? found.raw.slice(0, width)
                            : sheet.getRange(row, 1, 1, width).getValues()[0]);
  while (values.length < width) values.push('');
  Object.keys(patch).forEach(h => { if (idx[h] !== undefined) values[idx[h]] = patch[h]; });
  if (idx['version'] !== undefined) values[idx['version']] = Number(slot['version'] || 0) + 1;
  if (idx['更新日時'] !== undefined) values[idx['更新日時']] = new Date();
  sheet.getRange(row, 1, 1, width).setValues([values]);
  // **持ち帰った行をその場で最新にする。** 呼び出し元が同じ操作の中で
  // もう一度この枠を見るとき（取消 → 受付なし、変更 → 一覧の返却）に読み直さずに済む
  if (found.raw) for (let i = 0; i < width; i++) found.raw[i] = values[i];
  if (idemKey) {
    // 冪等キー → 枠ID。TTL より長く残す（掃除は sweepIdempotency_）
    PropertiesService.getScriptProperties().setProperty('idem_' + idemKey, String(slot['枠ID']));
  }
}

/** 仮予約を空きへ戻す。**履歴は消さずに残す。** */
function releaseRow_(found, reason) {
  const slot = found.slot;
  if (slot['予約ID']) logBooking_(slot, slot['状態'], ST.open, reason);
  writeRow_(found, {
    '状態': ST.open, '予約ID': '', '表示番号': '', '保持期限': '', '予約者名': '', '承認トークン': ''
  }, '');
}

const BOOKING_LOG = '予約履歴';

function logBooking_(slot, from, to, reason) {
  const book = book_();
  let sheet = book.getSheetByName(BOOKING_LOG);
  if (!sheet) {
    sheet = book.insertSheet(BOOKING_LOG);
    sheet.getRange(1, 1, 1, 8).setValues([['日時', '予約ID', '枠ID', '表示番号', '予約者名', '元の日時', '遷移', '理由']]);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([new Date(), slot['予約ID'] || '', slot['枠ID'] || '', slot['表示番号'] || '',
                   slot['予約者名'] || '', fmtHuman_(slot), from + ' → ' + to, reason || '']);
}

/* ------------------------------------------------------------------ *
 * 期限切れの掃除（時間トリガー。**正しさはこれに頼らない**）
 * ------------------------------------------------------------------ */

/**
 * 期限が近い未処理の仮予約を、1件につき1回だけ念押しする。
 *
 * **メールが迷惑メールへ入って気づかない**ケースの保険（Codex 指摘）。
 * `sweepExpiredHolds` から呼ばれる。
 */
function nudgeExpiringHolds_() {
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) return;
  const props = PropertiesService.getScriptProperties();
  const soon = new Date(Date.now() + 2 * 3600 * 1000);
  const base = webappUrl_();
  readSlots_B().forEach(s => {
    if (s['状態'] !== ST.hold || !s['保持期限']) return;
    const until = new Date(s['保持期限']);
    if (isNaN(until.getTime()) || until > soon || until <= new Date()) return;
    const key = 'nudged_' + String(s['予約ID']);
    if (props.getProperty(key)) return;
    props.setProperty(key, '1');
    try {
      MailApp.sendEmail(to, `【まもなく期限切れ ${s['表示番号']}】${fmtHuman_(s)}`,
        [`受付番号 ${s['表示番号']}（${s['予約者名']} 様・${fmtHuman_(s)}）の仮予約が、`,
         `${Utilities.formatDate(until, B_TZ, 'M月d日 HH:mm')} に期限切れになります。`,
         '',
         'LINEにメッセージが届いているなら、下のリンクから確定してください。',
         '届いていなければ、このまま放置して構いません。',
         '',
         base ? base + '?action=review&token=' + encodeURIComponent(String(s['承認トークン'])) : ''
        ].filter(Boolean).join(String.fromCharCode(10)));
    } catch (e) { /* 送れなくても掃除は続ける */ }
  });
}

function installBookingTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sweepExpiredHolds')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sweepExpiredHolds').timeBased().everyMinutes(30).create();
  return 'ok';
}

/**
 * 期限切れの仮予約を空きへ戻す。
 *
 * **これは掃除であって、正しさの保証ではない。**
 * `createHold_` も `decidePage_` も、自分でロックの中で期限を見ている。
 * トリガーが止まっても予約は壊れない。
 */
function sweepExpiredHolds() {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (e) { return; }
  try {
    const sheet = bookingSheet_();
    if (sheet.getLastRow() < 2) return;
    const idx = headerIndex_(sheet);
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
    for (let i = 0; i < rows.length; i++) {
      const o = {};
      Object.keys(idx).forEach(h => { o[h] = rows[i][idx[h]]; });
      // ロックの中で読み直しているので、掃除中に確定された行を空きへ戻すことはない
      if (o['状態'] === ST.hold && expired_(o)) {
        releaseRow_({ sheet: sheet, idx: idx, row: i + 2, slot: o }, '保持期限切れ（自動）');
      }
    }
  } finally {
    lock.releaseLock();
  }
  nudgeExpiringHolds_();   // ロックの外。メール送信で掃除を止めない
}

/* ------------------------------------------------------------------ *
 * 小道具
 * ------------------------------------------------------------------ */

/**
 * 「時刻」列を必ず `HH:mm` の文字列にする。
 *
 * **スプレッドシートに `10:00` と打つと、Google は時刻値（Date）に変換する。**
 * そのまま `String()` すると `Sat Dec 30 1899 10:00:00 GMT+0900` になり、
 * 表示も `split(':')` も JSON も壊れる。**セルの書式に依存しないよう、ここで吸収する。**
 * （`instanceof Date` は実行環境をまたぐと当てにならないので、メソッドの有無で見る）
 */
function timeOf_(slot) {
  const v = slot['時刻'];
  if (v && typeof v.getHours === 'function') return Utilities.formatDate(v, B_TZ, 'HH:mm');
  const s = String(v === null || v === undefined ? '' : v).trim();
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];
  const num = Number(s);                       // 0.4166… のようなシリアル値
  if (s !== '' && !isNaN(num) && num >= 0 && num < 1) {
    const mins = Math.round(num * 24 * 60);
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  return s;
}

function startOf_(slot) {
  const d = new Date(slot['日付']);
  const t = timeOf_(slot).split(':').map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t[0] || 0, t[1] || 0, 0);
}

function expired_(slot) {
  const until = slot['保持期限'];
  if (!until) return true;
  const d = new Date(until);
  return isNaN(d.getTime()) ? true : d <= new Date();
}

function isPublished_(slot) {
  const pub = String(slot['公開'] || PUB.auto);
  if (pub === PUB.never) return false;
  if (pub === PUB.now) return true;
  return new Date() >= publishAtFor_(slot['日付']);
}

function fmtDate_(v) { return Utilities.formatDate(new Date(v), B_TZ, 'yyyy-MM-dd'); }

function fmtHuman_(slot) {
  const d = new Date(slot['日付']);
  const w = '日月火水木金土'[d.getDay()];
  return Utilities.formatDate(d, B_TZ, 'M月d日') + `(${w}) ` + timeOf_(slot);
}

function randomHex_(bytes) {
  let s = '';
  for (let i = 0; i < bytes; i++) s += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
  return s;
}

/** 人が読む短い番号。**認証には使わない。** 衝突したら採り直す。 */
function displayCode_() {
  const alphabet = 'ACDEFGHJKLMNPQRTUVWXY3479';   // 紛らわしい字を外す
  const used = {};
  readSlots_B().forEach(s => { if (s['表示番号']) used[String(s['表示番号'])] = true; });
  for (let attempt = 0; attempt < 50; attempt++) {
    let c = '';
    for (let i = 0; i < 5; i++) c += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    if (!used[c]) return c;
  }
  throw new Error('display_code_collision');
}

function jsonOut_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function esc_(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 施主がスマホで見る画面。素朴でよいが、押し間違えない大きさにする。 */
function page_(title, body, form) {
  const css = 'body{margin:0;padding:28px 20px;font-family:-apple-system,BlinkMacSystemFont,' +
    '"Hiragino Sans","Yu Gothic",sans-serif;line-height:1.8;color:#34302e;background:#fbf8f4}' +
    'main{max-width:520px;margin:auto}h1{font-size:1.4rem;margin:0 0 18px}' +
    'dl{margin:0 0 18px;padding:16px;background:#fff;border-radius:14px;border:1px solid #e6ded7}' +
    'dt{font-size:.8rem;color:#706965;margin-top:10px}dt:first-child{margin-top:0}' +
    'dd{margin:2px 0 0;font-size:1.05rem}' +
    'button{display:block;width:100%;min-height:56px;margin:12px 0;border:0;border-radius:999px;' +
    'font:inherit;font-size:1.05rem;cursor:pointer}' +
    'button.ok{background:#34302e;color:#fff}button.no{background:#fff;color:#34302e;border:1px solid #cfc5bd}';
  // **外部の画像・フォント・解析タグを置かない**（Codex 指摘）。
  // トークン付きURLが Referer で外へ漏れるのを防ぐため no-referrer。
  return HtmlService.createHtmlOutput(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${esc_(title)}</title><style>${css}</style>` +
    `<main><h1>${esc_(title)}</h1>${body}${form}</main>`
  ).addMetaTag('viewport', 'width=device-width, initial-scale=1')
   .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);   // DENY は存在しない値
}


/* ==========================================================================
 * Admin.gs
 * ========================================================================== */

/**
 * 管理画面。**Apps Script 自身が返す。**
 *
 *   <WEBAPP_URL>?action=admin
 *
 * 静的HTMLで別に置かない理由:
 *  - 置き場所（GitHub Pages）に管理画面を公開したくない
 *  - URL と管理キーを毎回入力させたくない（URL はこの画面自身が知っている）
 *  - スマホから開けること。施主は PC を開かない日がある
 *
 * 守り:
 *  - 画面を出すだけなら誰でも開けるが、**中身は管理キーを入れるまで何も返さない。**
 *  - 状態を変える操作はすべて POST。GET では何も変わらない
 *  - すべての更新は ScriptLock の中で、version を照合してから行う
 *    （画面を開いたまま放置して、その間に予約が入った場合に上書きしないため）
 */

/* ------------------------------------------------------------------ *
 * ルーティング（Code.gs から呼ばれる）
 * ------------------------------------------------------------------ */

function handleAdminGet_(e) {
  const action = String((e && e.parameter && e.parameter.action) || '');
  if (action === 'admin') return adminPage_();
  return null;
}

function handleAdminPost_(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  if (action.indexOf('admin') !== 0 || action === 'admin') return null;
  if (!verifyKey_(p.key)) return jsonOut_({ ok: false, error: 'unauthorized' });

  // メールを送るだけ。シートを変えないのでロックは要らない
  if (action === 'adminTestMail') {
    try { return jsonOut_(adminTestMail_()); }
    catch (err) { return jsonOut_({ ok: false, error: String(err.message || err) }); }
  }

  // **読むだけの adminList はロックを取らない。**
  // ロックの取得はそれ自体が待ちを生む。画面を開くたびに待たされていた
  if (action === 'adminList') {
    try { return jsonOut_(adminList_(String(p.month || ''))); }
    catch (err) { return jsonOut_({ ok: false, error: String(err.message || err) }); }
  }

  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (err) { return jsonOut_({ ok: false, error: 'busy' }); }
  try {
    // **シートを読むのはここ1回だけ。** 以前は 探す → 書く → 一覧を作る で
    // 操作ごとに3〜4回読んでおり、それが管理画面の待ち時間の主因だった
    const t = slotTable_();
    let out;
    if (action === 'adminAdd') out = adminAdd_(p, t);
    else if (action === 'adminSet') out = adminSet_(p, t);
    else if (action === 'adminCancel') out = adminCancel_(p, t);
    else if (action === 'adminDelete') out = adminDelete_(p, t);
    else return jsonOut_({ ok: false, error: 'unsupported_action' });

    // **変更したら、その場で最新の一覧も返す。**
    // 画面が「変更 → 読み直し」で2往復していたのを1往復にする。
    // 表は書き込みで最新になっているので、ここで読み直さない
    if (out.ok) out.list = adminList_(String(p.month || ''), t);
    return jsonOut_(out);
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * 操作
 * ------------------------------------------------------------------ */

/**
 * その月の枠を全部返す。**管理画面なので予約者名も返す。**
 *
 * `t` を渡せばシートを読まない（変更操作のあと、同じ読み取りを使い回すため）。
 */
function adminList_(month, t) {
  const table = t || slotTable_();
  const rows = tableSlots_(table).filter(s => !month || fmtDate_(s['日付']).slice(0, 7) === month);
  const now = new Date();
  return {
    ok: true,
    month: month,
    // **画面が「いつ時点の一覧か」を出せるようにする。**
    // 開いたまま放置された画面が、古い空き状況を最新の顔で見せないため
    readAt: Utilities.formatDate(now, B_TZ, 'HH:mm:ss'),
    publishAt: month ? Utilities.formatDate(publishAtFor_(month + '-01'), B_TZ, 'yyyy-MM-dd HH:mm') : '',
    slots: rows.map(s => ({
      slotId: s['枠ID'],
      date: fmtDate_(s['日付']),
      time: timeOf_(s),
      state: String(s['状態'] || ST.open),
      publish: String(s['公開'] || PUB.auto),
      code: String(s['表示番号'] || ''),
      name: String(s['予約者名'] || ''),
      holdUntil: s['保持期限'] ? Utilities.formatDate(new Date(s['保持期限']), B_TZ, 'M/d HH:mm') : '',
      expired: String(s['状態']) === ST.hold && expired_(s),
      shown: isPublished_(s) && String(s['状態'] || ST.open) === ST.open && startOf_(s) > now,
      version: Number(s['version'] || 0)
    })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
  };
}

/**
 * 枠を足す。**同じ日時が既にあれば飛ばす（冪等）。**
 * 同じ月を2回作っても重複しないし、既にある予約を壊さない。
 */
function adminAdd_(p, t) {
  let want;
  try { want = JSON.parse(p.slots || '[]'); } catch (e) { return { ok: false, error: 'invalid_json' }; }
  if (!Array.isArray(want) || !want.length) return { ok: false, error: 'no_slots' };
  if (want.length > 200) return { ok: false, error: 'too_many' };

  const table = t || slotTable_();
  const sheet = table.sheet;
  const existing = {};
  tableSlots_(table).forEach(s => { existing[fmtDate_(s['日付']) + ' ' + timeOf_(s)] = true; });

  const publish = [PUB.auto, PUB.now, PUB.never].indexOf(String(p.publish)) === -1
    ? PUB.auto : String(p.publish);
  const idx = table.idx;
  const added = [];
  const skipped = [];
  const fresh = [];

  want.forEach(w => {
    const date = String(w.date || '').trim();
    const time = String(w.time || '').trim();
    if (!isDate_(date) || !isTime_(time)) { skipped.push(date + ' ' + time + '（書式）'); return; }
    if (existing[date + ' ' + time]) { skipped.push(date + ' ' + time + '（既にある）'); return; }
    existing[date + ' ' + time] = true;

    const row = new Array(Object.keys(idx).length).fill('');
    row[idx['枠ID']] = 's' + date.replace(/-/g, '').slice(2) + '-' + time.replace(':', '') + '-' + randomHex_(2);
    row[idx['日付']] = new Date(date + 'T00:00:00+09:00');
    row[idx['時刻']] = time;               // 文字列のまま入れる（時刻値へ変換させない）
    row[idx['状態']] = ST.open;
    row[idx['公開']] = publish;
    row[idx['version']] = 0;
    row[idx['更新日時']] = new Date();
    fresh.push(row);
    added.push(date + ' ' + time);
  });

  // **1件ずつ appendRow しない。** 12件足すと12回往復していた。まとめて1回で書く
  if (fresh.length) {
    // 行数は持ち帰った表から数える（`getLastRow()` をもう一度呼ばない）。
    // 表の1行目はヘッダーなので、次に書く行は rows.length + 2
    const start = table.rows.length + 2;
    sheet.getRange(start, 1, fresh.length, Object.keys(idx).length).setValues(fresh);
    // 「時刻」列を文字列書式にしておく（あとから手で打っても時刻値に化けないように）
    try { sheet.getRange(start, idx['時刻'] + 1, fresh.length, 1).setNumberFormat('@'); } catch (e) {}
    // **表にも足す。** このあと同じ読み取りで一覧を返すので、足した枠がすぐ映る
    fresh.forEach(r => table.rows.push(r));
  }
  return { ok: true, added: added, skipped: skipped };
}

/** 状態か公開を変える。**予約の入っている枠は状態を触らせない。** */
function adminSet_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }

  const patch = {};
  if (p.state) {
    const state = String(p.state);
    if ([ST.open, ST.closed].indexOf(state) === -1) return { ok: false, error: 'bad_state' };
    // 仮予約・確定は「取消」を通す。ここでは変えさせない
    if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) {
      return { ok: false, error: 'has_booking' };
    }
    patch['状態'] = state;
  }
  if (p.publish) {
    const publish = String(p.publish);
    if ([PUB.auto, PUB.now, PUB.never].indexOf(publish) === -1) return { ok: false, error: 'bad_publish' };
    patch['公開'] = publish;
  }
  if (!Object.keys(patch).length) return { ok: false, error: 'nothing_to_do' };

  writeRow_(found, patch, '');
  return { ok: true };
}

/** 予約を取り消して枠を空きへ戻す。**履歴には残す。** */
function adminCancel_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) === -1) {
    return { ok: false, error: 'no_booking' };
  }
  // **過ぎた枠は空きに戻さない。** 戻すと過去の日付が受付可能に見える
  const reason = '管理画面から取消' + (p.reason ? '：' + String(p.reason).slice(0, 100) : '');
  releaseRow_(found, reason);
  if (startOf_(slot) <= new Date()) {
    // 表は書き戻し済みなので、ここで探し直してもシートは読まない
    writeRow_(findInTable_(table, String(p.slotId)), { '状態': ST.closed }, '');
  }
  return { ok: true };
}

/** 枠そのものを消す。**予約が付いていたものは消さない**（履歴との対応が切れる）。 */
function adminDelete_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) return { ok: false, error: 'has_booking' };
  // **枠行の「予約ID」を見るだけでは足りない。** 取消のときに消しているので、
  // 一度予約が入って取り消された枠が、そのまま消せてしまう（テストで検出）。
  // 履歴に残っている枠を消すと、予約履歴からの参照が切れる
  if (slot['予約ID'] || hasHistory_(String(slot['枠ID']))) return { ok: false, error: 'has_history' };
  found.sheet.deleteRow(found.row);
  // **表からも抜く。** 抜かないと、このあと返す一覧に消したはずの枠が残り、
  // それより下の行の行番号もずれる
  table.rows.splice(found.row - 2, 1);
  return { ok: true };
}

/** その枠IDが予約履歴に出てくるか。 */
function hasHistory_(slotId) {
  if (!slotId) return false;
  const sheet = book_().getSheetByName(BOOKING_LOG);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v).trim());
  const col = head.indexOf('枠ID');
  if (col === -1) return false;
  return sheet.getRange(2, col + 1, sheet.getLastRow() - 1, 1).getValues()
    .some(r => String(r[0]) === slotId);
}

/**
 * 月末リマインドを、いますぐ1通送って確かめる。
 *
 * **本番の `remindMonthlySlots` は25日と28日にしか動かない。**
 * しかも「翌月の枠が空のときだけ」送るので、正しく設定できていても
 * 何も起きないのが正常。それだと届くかどうか永久に分からないので、
 * ここから手で1通出せるようにする。
 *
 * 判定結果（翌月に何件あるか／本番なら送るか）も一緒に返す。
 */
function adminTestMail_() {
  if (typeof countBookableSlots_ !== 'function') {
    return { ok: false, error: 'reminder_not_installed' };
  }
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) return { ok: false, error: 'no_email' };
  if (MailApp.getRemainingDailyQuota() < 1) return { ok: false, error: 'mail_quota_exhausted' };

  const monthKey = nextMonthKey_(new Date());
  const n = countBookableSlots_(monthKey);
  const label = monthKey.replace('-', '年') + '月';

  MailApp.sendEmail({
    to: to,
    subject: '【テスト】hikari hitoiro 月末リマインド',
    body: [
      'これは管理画面から送ったテストです。**本番のお知らせではありません。**',
      '',
      `${label}に、予約できる枠は現在 ${n} 件あります。`,
      n > 0
        ? '→ 枠が入っているので、本番のリマインドは送られません（これが正常です）。'
        : '→ 枠が0件なので、25日と28日に本番のリマインドが届きます。',
      '',
      'このメールが届いたということは、宛先の設定は正しくできています。',
      '',
      '---',
      '本番のお知らせは、翌月の枠が1件も無いときだけ、25日と28日の朝に届きます。',
      'トリガーが止まると何も届かなくなるので、月末には管理画面を一度開いて確かめてください。'
    ].join(String.fromCharCode(10))
  });

  // **宛先をそのまま返さない。** 管理キーで守られてはいるが、必要のない情報は出さない
  return { ok: true, to: to.replace(/^(.)[^@]*(@.*)$/, '$1***$2'),
           month: monthKey, bookable: n, wouldSend: n === 0 };
}

function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
function isTime_(s) { return /^\d{2}:\d{2}$/.test(s); }

/* ------------------------------------------------------------------ *
 * 画面
 * ------------------------------------------------------------------ */

function adminPage_() {
  const url = webappUrl_();
  const html =
'<!doctype html><meta charset="utf-8">' +
'<meta name="viewport" content="width=device-width,initial-scale=1">' +
'<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
'<title>予約枠の管理｜hikari hitoiro</title>' +
'<style>' + adminCss_() + '</style>' +
'<main>' +
'<h1>予約枠の管理</h1>' +

'<section id="gate"><p>管理キーを入れてください。</p>' +
'<input id="key" type="password" autocomplete="current-password" placeholder="管理キー">' +
'<button id="enter" class="primary">開く</button>' +
'<p class="msg" id="gateMsg"></p></section>' +

'<section id="app" hidden>' +
'<div class="bar"><button id="prevM" class="ghost" aria-label="前の月">←</button>' +
'<strong id="label"></strong>' +
'<button id="nextM" class="ghost" aria-label="次の月">→</button></div>' +
'<p class="note" id="publishNote"></p>' +

// **いつ時点の表示かを必ず出す。** 覚えた月をすぐ出す代わりに、
// それが「いま」なのか「さっき」なのかを黙らない
'<div class="freshbar"><p class="fresh" id="fresh" aria-live="polite"></p>' +
'<button id="reload" class="ghost" type="button">最新にする</button></div>' +

'<div class="cal">' +
'<div class="week"><span>日</span><span>月</span><span>火</span><span>水</span>' +
'<span>木</span><span>金</span><span>土</span></div>' +
'<div class="days" id="days" role="grid" aria-label="日付を選ぶ"></div>' +
'<p class="legend"><span class="sw sw-has"></span>枠あり　' +
'<span class="sw sw-bk"></span>予約あり　<span class="sw sw-sel"></span>選択中</p>' +
'</div>' +

'<div class="picked" id="picked"></div>' +

'<div class="adder">' +
'<p class="lbl">時間帯（複数えらべます）</p>' +
'<div class="chips" id="chips"></div>' +
'<div class="row2"><input id="customTime" type="time" step="900" aria-label="その他の時間">' +
'<button id="addChip" class="ghost">この時間を足す</button></div>' +
'<p class="lbl">公開</p>' +
'<select id="pub">' +
'<option value="自動">自動（公開日が来たら出す）</option>' +
'<option value="即時">即時（すぐ出す）</option>' +
'<option value="なし">なし（サイトに出さない）</option>' +
'</select>' +
'<button id="add" class="primary" disabled>日付と時間を選んでください</button>' +
'<p class="note">同じ日時が既にあれば飛ばします。<strong>何度押しても重複しません。</strong></p>' +
'</div>' +

'<p class="msg" id="msg"></p>' +
'<p class="note"><button id="testMail" class="ghost">リマインドのテストメールを送る</button></p>' +
'<h2 class="sub">この月の枠</h2>' +
'<div id="list"></div>' +
'</section></main>' +
'<script>' + adminJs_(url) + '</script>';

  return HtmlService.createHtmlOutput(html)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setTitle('予約枠の管理')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);   // DENY は存在しない値
}

function adminCss_() {
  return 'body{margin:0;padding:20px 16px 60px;background:#fbf8f4;color:#34302e;line-height:1.7;' +
    'font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic",sans-serif}' +
    'main{max-width:680px;margin:auto}h1{font-size:1.35rem;margin:0 0 18px}' +
    'h2.sub{font-size:1rem;margin:26px 0 10px;padding-top:18px;border-top:1px solid #e6ded7}' +
    'input,select,button{font:inherit}' +
    'input,select{width:100%;min-height:48px;padding:10px 12px;border:1px solid #ded5ce;' +
    'border-radius:10px;background:#fff;color:#34302e;box-sizing:border-box}' +
    'button{min-height:48px;padding:10px 18px;border:0;border-radius:999px;cursor:pointer}' +
    'button.primary{background:#34302e;color:#fff;width:100%;margin-top:18px}' +
    'button.ghost{background:#fff;border:1px solid #ded5ce;color:#34302e}' +
    'button:disabled{opacity:.4;cursor:not-allowed}' +
    '.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:18px 0 6px}' +
    '.bar button{min-width:56px}.bar strong{font-size:1.15rem}' +
    '.note{font-size:.82rem;color:#706965;margin:6px 0 0}' +
    '.freshbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:8px 0 0}' +
    '.fresh{font-size:.78rem;color:#706965;margin:0;min-height:1.4em}' +
    '.fresh.chk{color:#8a7f78}.fresh.err{color:#a8323f;font-weight:700}' +
    '.freshbar button{flex:0 0 auto;min-height:40px;padding:6px 14px;font-size:.8rem}' +
    '.lbl{font-size:.85rem;color:#706965;margin:18px 0 6px;font-weight:700}' +
    '.msg{min-height:1.6em;font-size:.9rem;margin:14px 0 0}' +
    '.msg.err{color:#a8323f}.msg.ok{color:#2f6b46}' +
    /* カレンダー */
    '.cal{background:#fff;border:1px solid #ded5ce;border-radius:16px;padding:14px 12px;margin:12px 0}' +
    '.week,.days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}' +
    '.week span{text-align:center;font-size:.72rem;color:#706965;padding-bottom:4px}' +
    '.days button{min-height:52px;padding:2px;border:1px solid transparent;border-radius:10px;' +
    'background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}' +
    '.days button:disabled{cursor:not-allowed}' +
    '.days .past .n{opacity:.28}' +
    '.days .past .dot{opacity:.5}' +
    '.days button .n{font-size:.95rem;line-height:1}' +
    '.days button .dot{width:6px;height:6px;border-radius:50%;background:transparent}' +
    '.days .has .dot{background:#a9b6a0}.days .bk .dot{background:#c67b83}' +
    '.days button[aria-pressed="true"]{background:#34302e;color:#fff;border-color:#34302e}' +
    '.days button[aria-pressed="true"] .dot{background:#fff}' +
    '.legend{font-size:.74rem;color:#706965;margin:10px 0 0;text-align:center}' +
    '.sw{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle}' +
    '.sw-has{background:#a9b6a0}.sw-bk{background:#c67b83}.sw-sel{background:#34302e}' +
    /* 選択中 */
    '.picked{min-height:1.6em;font-size:.88rem;display:flex;flex-wrap:wrap;gap:6px;align-items:center}' +
    '.picked .tagd{background:#efe8e1;border-radius:999px;padding:3px 12px;font-size:.82rem}' +
    '.picked button{min-height:36px;padding:4px 14px;font-size:.8rem;background:#fff;' +
    'border:1px solid #ded5ce}' +
    /* 追加フォーム */
    '.adder{background:#fff;border:1px solid #ded5ce;border-radius:16px;padding:14px 16px;margin:14px 0 0}' +
    '.chips{display:flex;flex-wrap:wrap;gap:6px}' +
    '.chips button{min-height:44px;padding:8px 16px;border:1px solid #ded5ce;background:#fff}' +
    '.chips button[aria-pressed="true"]{background:#34302e;color:#fff;border-color:#34302e}' +
    '.row2{display:flex;gap:8px;margin-top:10px;align-items:center}' +
    '.row2 input{flex:1 1 auto}.row2 button{flex:0 0 auto}' +
    /* 一覧 */
    '.daygroup{margin-bottom:14px}' +
    '.daygroup .dh{font-weight:700;font-size:.92rem;margin-bottom:6px}' +
    '.slot{background:#fff;border:1px solid #ded5ce;border-radius:14px;padding:10px 14px;margin-bottom:8px}' +
    '.slot .head{display:flex;justify-content:space-between;gap:10px;align-items:baseline}' +
    '.slot .when{font-size:1.02rem;font-weight:700}' +
    '.tag{font-size:.75rem;padding:2px 10px;border-radius:999px;border:1px solid #ded5ce}' +
    '.t-open{background:#eef5ef;border-color:#bcd8c4}.t-hold{background:#fdf3e3;border-color:#e6cf9e}' +
    '.t-booked{background:#34302e;color:#fff;border-color:#34302e}.t-closed{background:#f1ecea;color:#706965}' +
    '.who{font-size:.85rem;color:#706965;margin-top:4px}' +
    '.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}' +
    '.acts button{min-height:44px;font-size:.82rem;padding:6px 14px}' +
    '.hidden-note{font-size:.78rem;color:#a08c7d;margin-top:4px}';
}

/**
 * 画面のふるまい。**待たせないことと、古いものを最新の顔で見せないことの両立。**
 *
 * 1. 月を覚える（`cache`）。←→ を押した瞬間は覚えた分を出し、**必ず裏で取り直す。**
 *    以前は押すたびに往復が終わるまで真っ白で待たされていた。
 * 2. 覚えた分を出しているあいだも、**いつ時点の表示かを画面に出す**（`#fresh`）。
 *    黙って古い空き状況を見せると、埋まった枠を空きだと思って操作する。
 * 3. **戻ってきたら必ず取り直す**（タブ復帰・フォーカス・60秒ごと）。
 *    予約は施主が見ていないあいだに入る。開きっぱなしの画面が一番危ない。
 * 4. 変更したら、返ってきた一覧で覚え直し、**それ以外の月は捨てる。**
 *    月をまたいで枠を足したとき、返ってこなかった月が古いまま残る。
 *
 * 覚えた分に対して操作しても壊れない。更新は version を照合するので、
 * ずれていればサーバが `stale` を返す（そこで読み直す）。
 */
function adminJs_(url) {
  return "(()=>{const API=" + JSON.stringify(url) + ";" + [
    "const $=i=>document.getElementById(i);let KEY='',view=new Date(),slots=[],busy=false;",
    "const wd=['日','月','火','水','木','金','土'];",
    "const days=new Set();const times=new Set(['10:00','13:00']);",
    "const PRESET=['09:00','10:00','11:00','13:00','14:00','15:00','16:00'];",
    "const cache={},inflight={};let checking=0,lastCheck=0,drawn='',mutating=0;",
    "function ym(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')}",
    "function iso(d){return ym(d)+'-'+String(d.getDate()).padStart(2,'0')}",
    "function say(el,t,cls){el.textContent=t;el.className=(el.id==='fresh'?'fresh':'msg')+(cls?' '+cls:'')}",
    "async function call(action,extra){",
    "  const body=new URLSearchParams(Object.assign({action:action,key:KEY},extra||{}));",
    "  const r=await fetch(API,{method:'POST',body:body});const d=await r.json();",
    "  if(!d.ok)throw new Error(d.error||'unknown');return d}",
    /* --- いつ時点の表示か --- */
    "function stamp(){const el=$('fresh'),c=cache[ym(view)];",
    "  if(checking>0){say(el,'空き状況を確認しています…','chk');return}",
    "  if(!c){say(el,'');return}",
    "  if(c.error){say(el,c.readAt+' 時点の表示です。最新か確認できていません','err');return}",
    "  say(el,c.readAt+' 時点')}",
    /* --- 取得。同じ月への往復は1本にまとめる --- */
    "function fetchMonth(m){",
    "  if(inflight[m])return inflight[m];",
    "  checking++;stamp();",
    "  const done=()=>{delete inflight[m];checking--;stamp()};",
    "  inflight[m]=call('adminList',{month:m}).then(d=>{",
    "      cache[m]={month:m,slots:d.slots,publishAt:d.publishAt,readAt:d.readAt,error:false};",
    "      done();return cache[m]},",
    "    e=>{if(cache[m])cache[m].error=true;done();throw e});",
    "  return inflight[m]}",
    /* --- 描き替え。中身が同じなら触らない（押そうとしたボタンが動かないように） --- */
    "function apply(c){slots=c.slots||[];",
    "  const sig=c.month+'|'+c.publishAt+'|'+JSON.stringify(slots);",
    "  if(sig===drawn){stamp();return}",
    "  drawn=sig;",
    "  $('publishNote').textContent=c.publishAt?('「自動」の枠は '+c.publishAt+' にサイトへ出ます。'):'';",
    "  drawCal();drawPicked();render();refreshAdd();stamp()}",
    /* --- 月を出す。覚えていれば即座に出し、裏で必ず取り直す --- */
    "async function show(quiet){",
    "  const m=ym(view);",
    "  if(cache[m])apply(cache[m]);",
    "  else{slots=[];drawn='';$('label').textContent=view.getFullYear()+'年 '+(view.getMonth()+1)+'月';",
    "       $('days').replaceChildren();$('list').replaceChildren();drawPicked();refreshAdd()}",
    "  stamp();",
    "  try{const c=await fetchMonth(m);if(ym(view)===m)apply(c)}",
    "  catch(e){if(!quiet)say($('msg'),'読み込めません：'+e.message,'err');stamp()}",
    "  finally{lastCheck=Date.now();prefetch()}}",
    // **先読みは「次の月」だけ。** この画面の仕事はほとんど翌月分の入力で、
    // 前の月へ戻るのは稀。両隣を取ると、開くだけで往復が3回になる
    "function prefetch(){const d=new Date(view.getFullYear(),view.getMonth()+1,1),m=ym(d);",
    "  if(!cache[m]&&!inflight[m])fetchMonth(m).catch(()=>{})}",
    /* --- 変更のあとの覚え直し --- */
    "function absorb(list){const m=list.month||ym(view);",
    "  cache[m]={month:m,slots:list.slots,publishAt:list.publishAt,readAt:list.readAt,error:false};",
    "  Object.keys(cache).forEach(k=>{if(k!==m)delete cache[k]});lastCheck=Date.now();",
    "  if(ym(view)===m)apply(cache[m]);else show(true)}",
    /* --- 目を離した隙に入った予約を必ず拾う --- */
    "function revalidate(force){",
    "  if(!KEY||document.hidden||mutating)return;",
    "  if(!force&&Date.now()-lastCheck<20000)return;",
    "  lastCheck=Date.now();const m=ym(view);",
    "  fetchMonth(m).then(c=>{if(ym(view)===m)apply(c)}).catch(()=>{})}",
    "document.addEventListener('visibilitychange',()=>{if(!document.hidden)revalidate(true)});",
    "window.addEventListener('focus',()=>revalidate(false));",
    "setInterval(()=>revalidate(false),60000);",
    "$('reload').addEventListener('click',()=>revalidate(true));",
    /* --- 入口 --- */
    "$('enter').addEventListener('click',async()=>{",
    "  KEY=$('key').value.trim();if(!KEY)return;say($('gateMsg'),'確認中…');",
    "  try{const c=await fetchMonth(ym(view));",
    "    $('gate').hidden=true;$('app').hidden=false;drawChips();",
    "    apply(c);refreshAdd();lastCheck=Date.now();prefetch()}",
    "  catch(e){KEY='';say($('gateMsg'),e.message==='unauthorized'?'管理キーが違います':('つながりません：'+e.message),'err')}});",
    "$('key').addEventListener('keydown',e=>{if(e.key==='Enter')$('enter').click()});",
    /* --- 時間帯のチップ --- */
    "function drawChips(){",
    "  const box=$('chips');box.replaceChildren();",
    "  const all=PRESET.slice();times.forEach(t=>{if(all.indexOf(t)===-1)all.push(t)});",
    "  all.sort().forEach(t=>{const b=document.createElement('button');b.type='button';b.textContent=t;",
    "    b.setAttribute('aria-pressed',times.has(t)?'true':'false');",
    "    b.addEventListener('click',()=>{times.has(t)?times.delete(t):times.add(t);drawChips();refreshAdd()});",
    "    box.append(b)})}",
    "$('addChip').addEventListener('click',()=>{",
    "  const v=$('customTime').value;if(!v)return;times.add(v.slice(0,5));drawChips();refreshAdd()});",
    /* --- カレンダー --- */
    "function byDate(){const m={};slots.forEach(s=>{(m[s.date]=m[s.date]||[]).push(s)});return m}",
    "function drawCal(){",
    "  $('label').textContent=view.getFullYear()+'年 '+(view.getMonth()+1)+'月';",
    "  const map=byDate(),box=$('days');box.replaceChildren();",
    "  const y=view.getFullYear(),m=view.getMonth();",
    "  const n0=new Date(),today=new Date(n0.getFullYear(),n0.getMonth(),n0.getDate());",
    "  for(let i=0;i<new Date(y,m,1).getDay();i++)box.append(document.createElement('span'));",
    "  const last=new Date(y,m+1,0).getDate();",
    "  for(let n=1;n<=last;n++){",
    "    const d=new Date(y,m,n),key=iso(d),here=map[key]||[];",
    "    const b=document.createElement('button');b.type='button';",
    "    const booked=here.some(s=>s.state==='仮予約'||s.state==='確定');",
    "    const past=d<today;",
    "    b.className=(here.length?'has ':'')+(booked?'bk ':'')+(past?'past':'');",
    "    b.disabled=past;",
    "    b.setAttribute('aria-pressed',days.has(key)?'true':'false');",
    "    b.setAttribute('aria-label',(m+1)+'月'+n+'日('+wd[d.getDay()]+')'+",
    "      (here.length?'　枠'+here.length+'件':'　枠なし')+(booked?'　予約あり':''));",
    "    const num=document.createElement('span');num.className='n';num.textContent=n;",
    "    const dot=document.createElement('span');dot.className='dot';",
    "    b.append(num,dot);",
    "    b.addEventListener('click',()=>{days.has(key)?days.delete(key):days.add(key);",
    "      drawCal();drawPicked();refreshAdd()});",
    "    box.append(b)}}",
    "function drawPicked(){",
    "  const box=$('picked');box.replaceChildren();",
    "  if(!days.size){const s=document.createElement('span');s.className='note';",
    "    s.textContent='カレンダーで日付を選んでください（複数えらべます）。';box.append(s);return}",
    "  const sorted=[...days].sort();",
    "  sorted.forEach(k=>{const t=document.createElement('span');t.className='tagd';",
    "    const d=new Date(k+'T00:00:00');t.textContent=(d.getMonth()+1)+'/'+d.getDate()+'('+wd[d.getDay()]+')';",
    "    box.append(t)});",
    "  const c=document.createElement('button');c.type='button';c.textContent='選択をやめる';",
    "  c.addEventListener('click',()=>{days.clear();drawCal();drawPicked();refreshAdd()});box.append(c)}",
    "function refreshAdd(){",
    "  const n=days.size*times.size,b=$('add');b.disabled=!n||busy;",
    "  b.textContent=n?('選んだ'+days.size+'日に'+times.size+'つの時間帯を追加（計'+n+'件）')",
    "                 :'日付と時間を選んでください'}",
    /* **月移動は待たせない。** 覚えた分をすぐ出して、裏で取り直す */
    "$('prevM').addEventListener('click',()=>{view=new Date(view.getFullYear(),view.getMonth()-1,1);show()});",
    "$('nextM').addEventListener('click',()=>{view=new Date(view.getFullYear(),view.getMonth()+1,1);show()});",
    /* --- まとめて追加 --- */
    "$('add').addEventListener('click',async()=>{",
    "  if(!days.size||!times.size||busy)return;",
    "  const want=[];[...days].sort().forEach(d=>[...times].sort().forEach(t=>want.push({date:d,time:t})));",
    "  busy=true;mutating++;refreshAdd();say($('msg'),'追加しています…');",
    "  try{const d=await call('adminAdd',{slots:JSON.stringify(want),publish:$('pub').value,month:ym(view)});",
    "    say($('msg'),d.added.length+'件を追加しました'+",
    "      (d.skipped.length?'（'+d.skipped.length+'件は既にあるので飛ばしました）':''),'ok');",
    "    days.clear();busy=false;mutating--;drawn='';",
    "    if(d.list)absorb(d.list);else{Object.keys(cache).forEach(k=>delete cache[k]);await show()}",
    "    refreshAdd()}",
    "  catch(e){busy=false;mutating--;refreshAdd();say($('msg'),'追加できませんでした：'+e.message,'err')}});",
    /* --- 一覧 --- */
    "function render(){",
    "  const box=$('list');box.replaceChildren();",
    "  if(!slots.length){const p=document.createElement('p');p.className='note';",
    "    p.textContent='この月にはまだ枠がありません。';box.append(p);return}",
    "  const map=byDate();",
    "  Object.keys(map).sort().forEach(date=>{",
    "    const g=document.createElement('div');g.className='daygroup';",
    "    const h=document.createElement('div');h.className='dh';",
    "    const d=new Date(date+'T00:00:00');",
    "    h.textContent=(d.getMonth()+1)+'月'+d.getDate()+'日('+wd[d.getDay()]+')';g.append(h);",
    "    map[date].forEach(s=>g.append(slotCard(s)));box.append(g)})}",
    "function slotCard(s){",
    "  const el=document.createElement('div');el.className='slot';",
    "  const head=document.createElement('div');head.className='head';",
    "  const when=document.createElement('span');when.className='when';when.textContent=s.time;",
    "  const tag=document.createElement('span');",
    "  const cls={'空き':'t-open','仮予約':'t-hold','確定':'t-booked','受付なし':'t-closed','無効':'t-closed'};",
    "  tag.className='tag '+(cls[s.state]||'');tag.textContent=s.expired?'仮予約（期限切れ）':s.state;",
    "  head.append(when,tag);el.append(head);",
    "  if(s.name||s.code){const w=document.createElement('div');w.className='who';",
    "    w.textContent=[s.code?'受付番号 '+s.code:'',s.name?s.name+' 様':'',s.holdUntil?'期限 '+s.holdUntil:''].filter(Boolean).join('　');",
    "    el.append(w)}",
    "  if(s.state==='空き'&&!s.shown){const n=document.createElement('div');n.className='hidden-note';",
    "    n.textContent='公開：'+s.publish+'（いまサイトには出ていません）';el.append(n)}",
    "  const acts=document.createElement('div');acts.className='acts';",
    "  const act=(text,fn)=>{const b=document.createElement('button');b.type='button';b.className='ghost';",
    "    b.textContent=text;b.addEventListener('click',()=>fn(b));acts.append(b)};",
    "  if(s.state==='空き'){",
    "    act('受付を止める',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'受付なし'}));",
    "    if(s.publish!=='即時')act('すぐ公開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'即時'}));",
    "    if(s.publish!=='なし')act('出さない',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'なし'}));",
    "    act('消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "  }else if(s.state==='受付なし'){",
    "    act('受付を再開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'空き'}));",
    "    act('消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "  }else{",
    "    act('予約を取り消す',b=>{if(confirm((s.name||'この予約')+' を取り消して、枠を空きに戻しますか？'))",
    "      run(b,'adminCancel',{slotId:s.slotId,version:s.version})});}",
    "  el.append(acts);return el}",
    "$('testMail').addEventListener('click',async b=>{",
    "  const btn=$('testMail');btn.disabled=true;say($('msg'),'送信しています…');",
    "  try{const d=await call('adminTestMail',{});",
    "    say($('msg'),d.to+' に送りました。'+d.month.replace('-','年')+'月の枠は'+d.bookable+'件（'+",
    "      (d.wouldSend?'0件なので本番のお知らせが届きます':'入っているので本番は送られません')+'）','ok')}",
    "  catch(e){const m={no_email:'送り先（REMIND_EMAIL）が設定されていません',",
    "    reminder_not_installed:'Reminder.gs が入っていません',",
    "    mail_quota_exhausted:'今日の送信上限に達しています'};",
    "    say($('msg'),m[e.message]||('送れませんでした：'+e.message),'err')}",
    "  finally{btn.disabled=false}});",
    "async function run(btn,action,extra){",
    "  btn.disabled=true;mutating++;say($('msg'),'処理中…');",
    "  try{const d=await call(action,Object.assign({month:ym(view)},extra));",
    "    say($('msg'),'変更しました','ok');mutating--;drawn='';",
    "    if(d.list)absorb(d.list);else{Object.keys(cache).forEach(k=>delete cache[k]);await show()}}",
    "  catch(e){btn.disabled=false;mutating--;",
    "    const m={stale:'ほかで変更されています。読み直します',",
    "      has_booking:'予約が入っているので変えられません（先に取り消してください）',",
    "      has_history:'予約の履歴があるので消せません。「受付を止める」を使ってください',",
    "      no_booking:'この枠に予約はありません',busy:'混み合っています。少し待ってください'};",
    "    say($('msg'),m[e.message]||('できませんでした：'+e.message),'err');",
    "    if(e.message==='stale'){delete cache[ym(view)];drawn='';show(true)}}}",
    "})();"
  ].join("");
}


/* ==========================================================================
 * Reminder.gs
 * ========================================================================== */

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
