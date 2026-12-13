const assert = require('node:assert/strict');
const { test } = require('node:test');
const { inflateSync } = require('node:zlib');
const XLSX = require('xlsx');
const db = require('../dist/database/ormconfig');
const { ReportsService } = require('../dist/reports/reports.service');
const { displayVietnamDate } = require('../dist/common/date-display');

function makeReports() {
  return new ReportsService({
    getAllFields: async () => [],
    getAllUsers: async () => [],
  });
}

function readFirstSheet(buffer) {
  const workbook = XLSX.read(buffer, { cellNF: true });
  return workbook.Sheets[workbook.SheetNames[0]];
}

function pdfText(buffer) {
  const text = [];
  for (const match of buffer.toString('latin1').matchAll(/stream\r?\n([\s\S]+?)\r?\nendstream/g)) {
    let content;
    try {
      content = inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const [, operands] of content.matchAll(/\[([^\]]+)\]\s*TJ/g)) {
      text.push(Array.from(operands.matchAll(/<([0-9a-f]+)>/gi), ([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join(''));
    }
  }
  return text.join('\n');
}

test('report filters preserve canonical dates and SQL TIME is serialized as HH:mm', async (t) => {
  const booking_date = new Date('2026-04-09T00:00:00Z');
  t.mock.method(db, 'executeQuery', async (query, params) => {
    assert.match(query, /CAST\(b\.created_at AS DATE\) >= @startDate/);
    assert.match(query, /CAST\(b\.created_at AS DATE\) <= @endDate/);
    assert.match(query, /ORDER BY b\.created_at DESC/);
    assert.deepEqual([params.startDate.value, params.endDate.value], ['2026-04-09', '2026-04-11']);
    return [{
      id: 1, booking_date,
      start_time: new Date('1970-01-01T18:30:00Z'),
      end_time: new Date('1970-01-01T20:00:00Z'),
    }];
  });
  const result = await makeReports().getBookings({ startDate: '2026-04-09', endDate: '2026-04-11' });
  assert.equal(result.data[0].booking_date, booking_date);
  assert.deepEqual([result.data[0].start_time, result.data[0].end_time], ['18:30', '20:00']);
});

test('booking CSV, Excel and PDF show the selected calendar date', async (t) => {
  const reports = makeReports();
  t.mock.method(reports, 'getBookings', async () => ({ data: [
    { id: 1, booking_date: '2026-04-09', start_time: '18:30:00', end_time: '20:00' },
    { id: 2, booking_date: new Date('2026-01-10T00:00:00Z'), start_time: null, end_time: '30:00' },
    { id: 3, booking_date: '2026-02-30', start_time: null, end_time: null },
  ] }));

  const csv = await reports.exportReportCSV('bookings', {});
  assert.match(csv, /"1","09\/04\/26","18:30","20:00"/);
  assert.match(csv, /"2","10\/01\/26","—","—"/);
  assert.match(csv, /"3","—","—","—"/);

  const sheet = readFirstSheet(await reports.exportReportExcel('bookings', {}));
  assert.equal(sheet.B2.t, 'n');
  assert.equal(sheet.B2.z, 'dd/mm/yy');
  assert.equal(sheet.B2.w, '09/04/26');
  assert.equal(sheet.B3.w, '10/01/26');
  assert.deepEqual([sheet.B2, sheet.B3].sort((a, b) => a.v - b.v).map(cell => cell.w), ['10/01/26', '09/04/26']);
  assert.equal(sheet.B4.v, '—');

  const pdf = await reports.exportReportPDF('bookings', {});
  const text = pdfText(pdf);
  assert.match(text, /09\/04\/26/);
  assert.match(text, /18:30/);
  assert.match(text, /20:00/);
});

test('payment report uses the SQL wall clock and UTC report issue date converts to Vietnam', async (t) => {
  const reports = makeReports();
  t.mock.method(reports, 'getPayments', async () => ({ data: [
    { id: 1, created_at: new Date('2026-04-09T23:30:00Z') },
    { id: 2, created_at: new Date('2026-04-10T00:05:00Z') },
    { id: 3, created_at: null },
  ] }));
  assert.equal(displayVietnamDate(new Date('2026-04-09T18:30Z')), '10/04/26');
  const csv = await reports.exportReportCSV('payments', {});
  assert.match(csv, /"09\/04\/26 23:30"/);
  assert.match(csv, /"10\/04\/26 00:05"/);
  const sheet = readFirstSheet(await reports.exportReportExcel('payments', {}));
  assert.equal(sheet.B2.t, 'n');
  assert.equal(sheet.B2.z, 'dd/mm/yy hh:mm');
  assert.equal(sheet.B2.w, '09/04/26 23:30');
  assert.equal(sheet.B3.w, '10/04/26 00:05');
  assert.ok(sheet.B2.v < sheet.B3.v);
  assert.equal(sheet.B4.v, '—');
  const text = pdfText(await reports.exportReportPDF('payments', {}));
  assert.match(text, /Ngay xuat: \d{2}\/\d{2}\/\d{2}/);
  assert.match(text, /09\/04\/26 23:30/);
  assert.match(text, /10\/04\/26 00:05/);
});
