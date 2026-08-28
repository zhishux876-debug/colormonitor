const BOOKING_CALENDAR_NAME = 'hikari hitoiro 予約枠';
const SLOT_TITLES = {
  open: '○ 予約可能',
  hold: '△ 仮押さえ',
  booked: '× 予約済み',
  closed: '－ 受付なし'
};

function setupBookingCalendar() {
  const existingId = PropertiesService.getScriptProperties().getProperty('BOOKING_CALENDAR_ID');
  if (existingId && CalendarApp.getCalendarById(existingId)) return existingId;
  const found = CalendarApp.getCalendarsByName(BOOKING_CALENDAR_NAME)[0];
  const calendar = found || CalendarApp.createCalendar(BOOKING_CALENDAR_NAME, {
    summary: 'カラー診断の予約可能枠・仮押さえ・予約済みを管理します。',
    timeZone: 'Asia/Tokyo'
  });
  PropertiesService.getScriptProperties().setProperty('BOOKING_CALENDAR_ID', calendar.getId());
  return calendar.getId();
}

function createNextMonthTemplate() {
  const calendar = getBookingCalendar_();
  const now = new Date();
  const year = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();
  const month = (now.getMonth() + 1) % 12;
  const last = new Date(year, month + 1, 0).getDate();
  for (let day = 1; day <= last; day++) {
    const date = new Date(year, month, day);
    if (date.getDay() === 0 || date.getDay() === 6) continue;
    createSlotIfMissing_(calendar, year, month, day, 10);
    createSlotIfMissing_(calendar, year, month, day, 14);
  }
}

function readCalendarSlots_() {
  const calendar = getBookingCalendar_();
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setMonth(end.getMonth() + 2);
  return calendar.getEvents(start, end).map(event => ({
    date: Utilities.formatDate(event.getStartTime(), 'Asia/Tokyo', 'yyyy-MM-dd'),
    time: Utilities.formatDate(event.getStartTime(), 'Asia/Tokyo', 'HH:mm'),
    status: statusFromTitle_(event.getTitle())
  })).filter(slot => slot.status);
}

function getBookingCalendar_() {
  const id = setupBookingCalendar();
  const calendar = CalendarApp.getCalendarById(id);
  if (!calendar) throw new Error('booking_calendar_not_found');
  return calendar;
}

function createSlotIfMissing_(calendar, year, month, day, hour) {
  const start = new Date(year, month, day, hour, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
  if (calendar.getEvents(start, end).length) return;
  calendar.createEvent(SLOT_TITLES.open, start, end, {
    description: '予定名を「○ 予約可能」「△ 仮押さえ」「× 予約済み」「－ 受付なし」のいずれかへ変更してください。'
  });
}

function statusFromTitle_(title) {
  if (title.indexOf('○') === 0) return '予約可能';
  if (title.indexOf('△') === 0) return '仮押さえ';
  if (title.indexOf('×') === 0) return '予約済み';
  if (title.indexOf('－') === 0 || title.indexOf('-') === 0) return '休み';
  return '';
}
