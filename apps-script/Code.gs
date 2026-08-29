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
const BUILD = '2026-08-29i';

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
