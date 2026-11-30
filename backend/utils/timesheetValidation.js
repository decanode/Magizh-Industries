const STATUSES = ['present', 'absent', 'leave', 'partial'];

// A full day is 8 hours. A partial day is any number of hours above 0 and below a full day.
const FULL_DAY_HOURS = 8;

const isIsoDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(String(value));
};

// Sundays are always a standard holiday (see backend/utils/payroll.js). The app greys them out,
// but the admin may still record attendance on one if needed.
const isSunday = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay() === 0;

// One day's bulk save: { entries: [{ employeeId, status, otHours, note }] }
const validateDayEntries = (date, entries) => {
  const errors = [];

  if (!isIsoDate(date)) {
    errors.push('date must be a valid date in YYYY-MM-DD format');
    return errors;
  }
  if (!Array.isArray(entries)) {
    errors.push('entries must be an array');
    return errors;
  }

  const seen = new Set();
  entries.forEach((entry, index) => {
    const label = `Row ${index + 1}`;

    if (!entry || typeof entry !== 'object' || !entry.employeeId) {
      errors.push(`${label}: employeeId is required`);
      return;
    }
    if (seen.has(entry.employeeId)) {
      errors.push(`${label}: duplicate entry for employee ${entry.employeeId}`);
    }
    seen.add(entry.employeeId);

    if (!STATUSES.includes(entry.status)) {
      errors.push(`${label}: status must be one of ${STATUSES.join(', ')}`);
    }

    const otHours = entry.otHours === undefined || entry.otHours === '' ? 0 : Number(entry.otHours);
    if (!Number.isFinite(otHours) || otHours < 0) {
      errors.push(`${label}: otHours must be a number of 0 or more`);
    } else if (entry.status !== 'present' && otHours > 0) {
      errors.push(`${label}: otHours can only be entered on a present day`);
    }

    if (entry.status === 'partial') {
      const hours = Number(entry.hours);
      if (!Number.isFinite(hours) || hours <= 0 || hours >= FULL_DAY_HOURS) {
        errors.push(`${label}: a partial day needs hours above 0 and below ${FULL_DAY_HOURS}`);
      }
    }
  });

  return errors;
};

// One employee, several days: [{ date, status, otHours, note }], all inside the given year/month.
const validateEmployeeDays = (year, month, days) => {
  if (!Array.isArray(days)) return ['days must be an array'];

  const errors = [];
  const prefix = `${year}-${String(month).padStart(2, '0')}-`;
  const seen = new Set();
  days.forEach((day, index) => {
    const label = `Row ${index + 1}`;
    if (!day || !isIsoDate(day.date)) {
      errors.push(`${label}: date must be a valid date in YYYY-MM-DD format`);
      return;
    }
    if (!day.date.startsWith(prefix)) errors.push(`${label}: ${day.date} is outside the selected month`);
    if (seen.has(day.date)) errors.push(`${label}: duplicate entry for ${day.date}`);
    seen.add(day.date);
    validateDayEntries(day.date, [{ employeeId: 'x', ...day }]).forEach((e) =>
      errors.push(`${label}: ${e.replace(/^Row 1: /, '')}`)
    );
  });
  return errors;
};

module.exports = {
  STATUSES,
  FULL_DAY_HOURS,
  isIsoDate,
  isSunday,
  validateDayEntries,
  validateEmployeeDays
};
