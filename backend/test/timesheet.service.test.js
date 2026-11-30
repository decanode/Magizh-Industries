// Runs only against the Firestore emulator. Without emulator env vars it skips, so it can never reach the cloud.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const emulatorReady =
  Boolean(process.env.FIRESTORE_EMULATOR_HOST) && (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

if (!emulatorReady) {
  test('timesheet service (needs the Firestore emulator)', {
    skip: 'set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT=demo-* to run'
  }, () => {});
} else {
  const { db } = require('../config/firebase');
  const TimesheetService = require('../services/TimesheetService');
  const service = new TimesheetService();
  const actor = 'test-admin';
  const touchedDates = new Set();

  after(async () => {
    const batch = db.batch();
    for (const date of touchedDates) {
      const snapshot = await db.collection('timesheetEntries').where('date', '==', date).get();
      snapshot.forEach((doc) => batch.delete(doc.ref));
    }
    await batch.commit();
  });

  test('saveDay stores one entry per employee, and getDay reads it back', async () => {
    const date = '2026-10-12';
    touchedDates.add(date);
    await service.saveDay(
      date,
      [
        { employeeId: 'ts-emp-1', status: 'present', otHours: 2.5 },
        { employeeId: 'ts-emp-2', status: 'absent' },
        { employeeId: 'ts-emp-3', status: 'leave', note: 'Festival' }
      ],
      actor
    );

    const day = await service.getDay(date);
    assert.equal(day['ts-emp-1'].status, 'present');
    assert.equal(day['ts-emp-1'].otHours, 2.5);
    assert.equal(day['ts-emp-2'].status, 'absent');
    assert.equal(day['ts-emp-3'].note, 'Festival');
  });

  test('re-saving a day overwrites the previous entries (corrections)', async () => {
    const date = '2026-10-13';
    touchedDates.add(date);
    await service.saveDay(date, [{ employeeId: 'ts-emp-1', status: 'absent' }], actor);
    await service.saveDay(date, [{ employeeId: 'ts-emp-1', status: 'present', otHours: 1 }], actor);

    const day = await service.getDay(date);
    assert.equal(day['ts-emp-1'].status, 'present');
    assert.equal(day['ts-emp-1'].otHours, 1);
  });

  test('getMonthlySummary aggregates day counts and OT hours per employee, and lists leave entries', async () => {
    const dates = ['2026-10-12', '2026-10-13', '2026-10-14'];
    dates.forEach((d) => touchedDates.add(d));

    await service.saveDay('2026-10-12', [{ employeeId: 'ts-emp-summary', status: 'present', otHours: 2 }], actor);
    await service.saveDay('2026-10-13', [{ employeeId: 'ts-emp-summary', status: 'leave', note: 'Sick' }], actor);
    await service.saveDay('2026-10-14', [{ employeeId: 'ts-emp-summary', status: 'absent' }], actor);

    const summary = await service.getMonthlySummary(2026, 10);
    const row = summary['ts-emp-summary'];
    assert.equal(row.presentDays, 1);
    assert.equal(row.absentDays, 1);
    assert.equal(row.leaveDays, 1);
    assert.equal(row.otHours, 2);
    assert.deepEqual(row.leaveEntries, [{ date: '2026-10-13', note: 'Sick' }]);
  });

  test('saveEmployeeDays / getEmployeeMonth: one employee across a month, shared with the By day view', async () => {
    ['2026-09-01', '2026-09-02', '2026-09-06', '2026-10-01'].forEach((d) => touchedDates.add(d));

    await service.saveEmployeeDays(
      'ts-emp-month',
      [
        { date: '2026-09-01', status: 'present', otHours: 3 },
        { date: '2026-09-02', status: 'leave', note: 'Fever' },
        { date: '2026-09-06', status: 'present' } // a Sunday, filled in on purpose
      ],
      actor
    );
    await service.saveEmployeeDays('ts-emp-month', [{ date: '2026-10-01', status: 'absent' }], actor);

    const september = await service.getEmployeeMonth('ts-emp-month', 2026, 9);
    assert.deepEqual(Object.keys(september).sort(), ['2026-09-01', '2026-09-02', '2026-09-06']);
    assert.equal(september['2026-09-01'].otHours, 3);
    assert.equal(september['2026-09-02'].note, 'Fever');

    // The By day view reads the very same records
    const day = await service.getDay('2026-09-01');
    assert.equal(day['ts-emp-month'].status, 'present');

    // Re-saving a day corrects it
    await service.saveEmployeeDays('ts-emp-month', [{ date: '2026-09-02', status: 'present' }], actor);
    const corrected = await service.getEmployeeMonth('ts-emp-month', 2026, 9);
    assert.equal(corrected['2026-09-02'].status, 'present');
  });

  test('HolidayService adds, lists by year/month, and removes holidays', async () => {
    const HolidayService = require('../services/HolidayService');
    const holidays = new HolidayService();
    await holidays.add('2026-08-15', 'Independence Day', actor);
    await holidays.add('2026-10-20', 'Test Holiday', actor);
    try {
      const year = await holidays.listByPrefix('2026');
      assert.ok(year.some((h) => h.date === '2026-08-15' && h.name === 'Independence Day'));
      const august = await holidays.listByPrefix('2026-08');
      assert.deepEqual(august.map((h) => h.date), ['2026-08-15']);
    } finally {
      await holidays.remove('2026-08-15');
      await holidays.remove('2026-10-20');
    }
    assert.equal((await holidays.listByPrefix('2026-08')).length, 0);
  });

  test('partial days store their hours; the monthly summary counts worked hours (present = 8)', async () => {
    ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'].forEach((d) => touchedDates.add(d));
    await service.saveDay('2026-09-14', [{ employeeId: 'ts-emp-partial', status: 'present' }], actor);
    await service.saveDay('2026-09-15', [{ employeeId: 'ts-emp-partial', status: 'partial', hours: 3 }], actor);
    await service.saveDay('2026-09-16', [{ employeeId: 'ts-emp-partial', status: 'partial', hours: 6 }], actor);
    await service.saveDay('2026-09-17', [{ employeeId: 'ts-emp-partial', status: 'absent' }], actor);

    const day = await service.getDay('2026-09-15');
    assert.equal(day['ts-emp-partial'].workedHours, 3);

    const row = (await service.getMonthlySummary(2026, 9))['ts-emp-partial'];
    assert.equal(row.presentDays, 1);
    assert.equal(row.partialDays, 2);
    assert.equal(row.absentDays, 1);
    assert.equal(row.workedHours, 8 + 3 + 6);
  });
}
