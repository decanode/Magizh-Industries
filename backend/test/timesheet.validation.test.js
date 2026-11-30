const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isSunday, validateDayEntries, validateEmployeeDays } = require('../utils/timesheetValidation');

test('isSunday detects the real calendar Sunday', () => {
  assert.equal(isSunday('2026-10-11'), true); // a Sunday
  assert.equal(isSunday('2026-10-12'), false); // a Monday
});

test('a valid day of entries passes validation', () => {
  const errors = validateDayEntries('2026-10-12', [
    { employeeId: 'e1', status: 'present', otHours: 2 },
    { employeeId: 'e2', status: 'absent' },
    { employeeId: 'e3', status: 'leave', note: 'Festival' }
  ]);
  assert.deepEqual(errors, []);
});

test('a Sunday is allowed (greyed out in the app, but the admin may fill it in)', () => {
  assert.deepEqual(validateDayEntries('2026-10-11', [{ employeeId: 'e1', status: 'present' }]), []);
});

test('validateEmployeeDays accepts a valid month of days', () => {
  const errors = validateEmployeeDays(2026, 10, [
    { date: '2026-10-12', status: 'present', otHours: 1 },
    { date: '2026-10-11', status: 'present' },
    { date: '2026-10-13', status: 'leave', note: 'Festival' }
  ]);
  assert.deepEqual(errors, []);
});

test('validateEmployeeDays rejects dates outside the month, duplicates and bad status', () => {
  const errors = validateEmployeeDays(2026, 10, [
    { date: '2026-11-01', status: 'present' },
    { date: '2026-10-05', status: 'present' },
    { date: '2026-10-05', status: 'absent' },
    { date: '2026-10-06', status: 'late' }
  ]);
  assert.ok(errors.some((e) => e.includes('outside the selected month')));
  assert.ok(errors.some((e) => e.includes('duplicate')));
  assert.ok(errors.some((e) => e.includes('status')));
});

test('validateEmployeeDays requires an array', () => {
  assert.ok(validateEmployeeDays(2026, 10, 'x').length > 0);
});

test('rejects a bad date format', () => {
  assert.ok(validateDayEntries('12-10-2026', []).some((e) => e.includes('date')));
});

test('rejects an unknown status', () => {
  const errors = validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'late' }]);
  assert.ok(errors.some((e) => e.includes('status')));
});

test('OT hours are rejected on a non-present day', () => {
  const errors = validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'absent', otHours: 2 }]);
  assert.ok(errors.some((e) => e.includes('otHours can only be entered on a present day')));
});

test('OT hours must be 0 or more', () => {
  const errors = validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'present', otHours: -1 }]);
  assert.ok(errors.some((e) => e.includes('otHours')));
});

test('rejects a duplicate employee in the same day', () => {
  const errors = validateDayEntries('2026-10-12', [
    { employeeId: 'e1', status: 'present' },
    { employeeId: 'e1', status: 'absent' }
  ]);
  assert.ok(errors.some((e) => e.includes('duplicate entry')));
});

test('rejects entries that are not an array', () => {
  assert.deepEqual(validateDayEntries('2026-10-12', 'nope'), ['entries must be an array']);
});

test('a partial day needs hours above 0 and below a full day', () => {
  assert.deepEqual(validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'partial', hours: 3 }]), []);
  assert.deepEqual(validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'partial', hours: 6.5 }]), []);
  for (const hours of [undefined, '', 0, -1, 8, 9]) {
    const errors = validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'partial', hours }]);
    assert.ok(errors.some((e) => e.includes('partial day needs hours')), `hours=${hours}`);
  }
});

test('OT hours are not allowed on a partial day', () => {
  const errors = validateDayEntries('2026-10-12', [{ employeeId: 'e1', status: 'partial', hours: 4, otHours: 1 }]);
  assert.ok(errors.some((e) => e.includes('otHours can only be entered on a present day')));
});
