const { db } = require('../config/firebase');

const docId = (employeeId, date) => `${employeeId}_${date}`;
const FULL_DAY_HOURS = 8;

// Hours worked that day: present = a full 8, partial = the hours entered, absent/leave = 0.
const workedHoursOf = (entry) => {
  if (entry.status === 'present') return FULL_DAY_HOURS;
  if (entry.status === 'partial') return Number(entry.hours) || 0;
  return 0;
};

class TimesheetService {
  constructor() {
    this.collection = db.collection('timesheetEntries');
  }

  // All entries saved for one calendar day, keyed by employeeId.
  async getDay(date) {
    const snapshot = await this.collection.where('date', '==', date).get();
    const entries = {};
    snapshot.forEach((doc) => {
      entries[doc.data().employeeId] = doc.data();
    });
    return entries;
  }

  // Overwrites the whole day in one batch. A day is always correctable - re-saving it replaces every row.
  async saveDay(date, entries, actorId) {
    const batch = db.batch();
    const now = new Date().toISOString();

    entries.forEach((entry) => {
      const ref = this.collection.doc(docId(entry.employeeId, date));
      const otHours = entry.otHours === undefined || entry.otHours === '' ? 0 : Number(entry.otHours);
      batch.set(ref, {
        employeeId: entry.employeeId,
        date,
        status: entry.status,
        workedHours: workedHoursOf(entry),
        otHours,
        note: entry.note ? String(entry.note).trim() : '',
        updatedAt: now,
        updatedBy: actorId
      });
    });

    await batch.commit();
    return this.getDay(date);
  }

  // One employee's saved entries for a month, keyed by date.
  async getEmployeeMonth(employeeId, year, month) {
    const pad = (n) => String(n).padStart(2, '0');
    const startDate = `${year}-${pad(month)}-01`;
    const endDate = `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}`;
    const snapshot = await this.collection.where('employeeId', '==', employeeId).get();
    const entries = {};
    snapshot.forEach((doc) => {
      const entry = doc.data();
      if (entry.date >= startDate && entry.date <= endDate) entries[entry.date] = entry;
    });
    return entries;
  }

  // Saves several days for one employee in one batch. Uses the same document ids as the By day screen, so both stay in step.
  async saveEmployeeDays(employeeId, days, actorId) {
    const batch = db.batch();
    const now = new Date().toISOString();
    days.forEach((day) => {
      const otHours = day.otHours === undefined || day.otHours === '' ? 0 : Number(day.otHours);
      batch.set(this.collection.doc(docId(employeeId, day.date)), {
        employeeId,
        date: day.date,
        status: day.status,
        workedHours: workedHoursOf(day),
        otHours,
        note: day.note ? String(day.note).trim() : '',
        updatedAt: now,
        updatedBy: actorId
      });
    });
    await batch.commit();
  }

  // Aggregates every entry in [year, month] by employee: day counts, OT hours, and the leave dates (for "leave history").
  async getMonthlySummary(year, month) {
    const pad = (n) => String(n).padStart(2, '0');
    const daysInMonth = new Date(year, month, 0).getDate();
    return this.getRangeSummary(`${year}-${pad(month)}-01`, `${year}-${pad(month)}-${pad(daysInMonth)}`);
  }

  // Same totals for any period. Dates are 'YYYY-MM-DD', both included.
  async getRangeSummary(startDate, endDate) {

    const snapshot = await this.collection.where('date', '>=', startDate).where('date', '<=', endDate).get();

    const byEmployee = {};
    const ensure = (employeeId) => {
      if (!byEmployee[employeeId]) {
        byEmployee[employeeId] = { employeeId, presentDays: 0, partialDays: 0, absentDays: 0, leaveDays: 0, workedHours: 0, otHours: 0, leaveEntries: [] };
      }
      return byEmployee[employeeId];
    };

    snapshot.forEach((doc) => {
      const entry = doc.data();
      const summary = ensure(entry.employeeId);
      if (entry.status === 'present') summary.presentDays += 1;
      else if (entry.status === 'partial') summary.partialDays += 1;
      else if (entry.status === 'absent') summary.absentDays += 1;
      else if (entry.status === 'leave') {
        summary.leaveDays += 1;
        summary.leaveEntries.push({ date: entry.date, note: entry.note || '' });
      }
      summary.workedHours += entry.workedHours ?? workedHoursOf(entry); // older records have no workedHours
      summary.otHours += Number(entry.otHours) || 0;
    });

    return byEmployee;
  }
}

module.exports = TimesheetService;
