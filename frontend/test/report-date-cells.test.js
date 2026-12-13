import assert from 'node:assert/strict';
import { test } from 'node:test';
import XLSX from 'xlsx';
import { reportDateCell } from '../src/utils/reportDateCells.js';

test('browser export uses the same display text and numeric Excel dates', () => {
  const date = '2026-04-09T00:00:00.000Z';
  const paymentTime = '2026-04-09T23:30:00.000Z';
  assert.equal(reportDateCell(date), '09/04/26');
  assert.equal(reportDateCell(paymentTime, { timestamp: true }), '09/04/26 23:30');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [reportDateCell(date, { excel: true }), reportDateCell(paymentTime, { excel: true, timestamp: true })],
    [reportDateCell('2026-01-10', { excel: true }), reportDateCell(null, { excel: true, timestamp: true })],
  ]), 'Sample');
  const file = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' });
  const { Sample: sheet } = XLSX.read(file, { cellNF: true }).Sheets;
  assert.equal(sheet.A1.t, 'n');
  assert.equal(sheet.A1.w, '09/04/26');
  assert.equal(sheet.B1.t, 'n');
  assert.equal(sheet.B1.w, '09/04/26 23:30');
  assert.ok(sheet.A2.v < sheet.A1.v);
  assert.equal(sheet.B2.v, '—');
});
