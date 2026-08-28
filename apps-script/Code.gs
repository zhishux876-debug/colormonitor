const SPREADSHEET_ID = '1-BBrzqBHXWEUUjKMKJmHN_vtkxEDry5RdB1tpGtSue8';
const SHEET_NAME = '予約枠';
const HEADERS = ['日付', '時間', '状態', '更新日時'];
const ALLOWED_STATUS = ['予約可能', '仮押さえ', '予約済み', '休み'];

function doGet(e) {
  const action = String((e && e.parameter && e.parameter.action) || 'availability');
  if (action === 'calendarAvailability') return json_({ ok: true, slots: readCalendarSlots_() });
  if (action === 'availability') return json_({ ok: true, slots: readSlots_() });
  return json_({ ok: false, error: 'unsupported_action' });
}

function doPost(e) {
  try {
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
  const book = SpreadsheetApp.openById(SPREADSHEET_ID);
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

function saveSlots_(slots) {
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
