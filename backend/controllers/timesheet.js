// Timesheet (admin only): one day's attendance for every active employee, and a monthly summary for the dashboard.
const TimesheetService = require('../services/TimesheetService');
const EmployeeService = require('../services/EmployeeService');
const HolidayService = require('../services/HolidayService');
const PayslipService = require('../services/PayslipService');
const { isIsoDate, isSunday, validateDayEntries, validateEmployeeDays } = require('../utils/timesheetValidation');

const timesheetService = new TimesheetService();
const employeeService = new EmployeeService();
const holidayService = new HolidayService();
const payslipService = new PayslipService();

// An active (not voided) payslip for the month means attendance edits may change pay, so the screens warn first.
const monthHasPayslip = async (year, month, employeeId) => {
  const payslips = await payslipService.list({ year, month, employeeId });
  return payslips.some((payslip) => payslip.status !== 'voided');
};

// GET /api/timesheet/day/:date - every active employee, each paired with their entry for that date (or null).
exports.getDay = async (req, res) => {
  try {
    const { date } = req.params;
    if (!isIsoDate(date)) {
      return res.status(400).json({ message: 'date must be a valid date in YYYY-MM-DD format' });
    }

    const [year, month] = date.split('-').map(Number);
    const [employees, entries, holidays, payslipExists] = await Promise.all([
      employeeService.list({ status: 'active' }),
      timesheetService.getDay(date),
      holidayService.listByPrefix(date),
      monthHasPayslip(year, month)
    ]);
    const holiday = holidays.find((item) => item.date === date);

    res.status(200).json({
      date,
      // Greyed out in the app, but the admin can still fill it in.
      isHoliday: isSunday(date) || Boolean(holiday),
      holidayName: holiday ? holiday.name : isSunday(date) ? 'Sunday' : '',
      payslipExists,
      employees: employees.map((employee) => ({
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        firstName: employee.firstName,
        lastName: employee.lastName,
        entry: entries[employee.id] || null
      }))
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load the timesheet for that day', error: error.message });
  }
};

// POST /api/timesheet/day/:date - overwrites the whole day's entries in one batch.
exports.saveDay = async (req, res) => {
  try {
    const { date } = req.params;
    const entries = req.body.entries;

    const errors = validateDayEntries(date, entries);
    if (errors.length > 0) {
      return res.status(400).json({ message: 'Validation failed', errors });
    }

    const saved = await timesheetService.saveDay(date, entries, req.user.userId);
    res.status(200).json({ message: 'Timesheet saved', date, entries: saved });
  } catch (error) {
    res.status(500).json({ message: 'Failed to save the timesheet', error: error.message });
  }
};

const parseYearMonth = (params) => {
  const year = parseInt(params.year, 10);
  const month = parseInt(params.month, 10);
  return Number.isInteger(year) && Number.isInteger(month) && month >= 1 && month <= 12 ? { year, month } : null;
};

// GET /api/timesheet/employee/:employeeId/month/:year/:month - one employee, every day of the month.
exports.getEmployeeMonth = async (req, res) => {
  try {
    const { employeeId } = req.params;
    const period = parseYearMonth(req.params);
    if (!period) return res.status(400).json({ message: 'year and month (1-12) are required' });

    const employee = await employeeService.getById(employeeId);
    if (!employee) return res.status(404).json({ message: 'Employee not found' });

    const { year, month } = period;
    const prefix = `${year}-${String(month).padStart(2, '0')}`;
    const [entries, holidays, payslipExists] = await Promise.all([
      timesheetService.getEmployeeMonth(employeeId, year, month),
      holidayService.listByPrefix(prefix),
      monthHasPayslip(year, month, employeeId)
    ]);
    const holidayNames = Object.fromEntries(holidays.map((item) => [item.date, item.name]));

    const daysInMonth = new Date(year, month, 0).getDate();
    const days = Array.from({ length: daysInMonth }, (_, index) => {
      const date = `${prefix}-${String(index + 1).padStart(2, '0')}`;
      const sunday = isSunday(date);
      return {
        date,
        isHoliday: sunday || date in holidayNames,
        holidayName: holidayNames[date] || (sunday ? 'Sunday' : ''),
        entry: entries[date] || null
      };
    });

    res.status(200).json({
      employee: {
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        firstName: employee.firstName,
        lastName: employee.lastName
      },
      year,
      month,
      payslipExists,
      days
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load the monthly timesheet', error: error.message });
  }
};

// POST /api/timesheet/employee/:employeeId/month/:year/:month - saves the given days for one employee.
exports.saveEmployeeMonth = async (req, res) => {
  try {
    const { employeeId } = req.params;
    const period = parseYearMonth(req.params);
    if (!period) return res.status(400).json({ message: 'year and month (1-12) are required' });

    const employee = await employeeService.getById(employeeId);
    if (!employee) return res.status(404).json({ message: 'Employee not found' });

    const errors = validateEmployeeDays(period.year, period.month, req.body.days);
    if (errors.length > 0) return res.status(400).json({ message: 'Validation failed', errors });

    await timesheetService.saveEmployeeDays(employeeId, req.body.days, req.user.userId);
    res.status(200).json({ message: 'Timesheet saved', saved: req.body.days.length });
  } catch (error) {
    res.status(500).json({ message: 'Failed to save the monthly timesheet', error: error.message });
  }
};

// GET /api/timesheet/holidays?year= - extra holidays (beyond Sundays) for a year.
exports.listHolidays = async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10);
    if (!Number.isInteger(year)) return res.status(400).json({ message: 'year is required' });
    res.status(200).json({ year, holidays: await holidayService.listByPrefix(String(year)) });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load holidays', error: error.message });
  }
};

// POST /api/timesheet/holidays { date, name }
exports.addHoliday = async (req, res) => {
  try {
    const { date, name } = req.body;
    if (!isIsoDate(date) || !name || !String(name).trim()) {
      return res.status(400).json({ message: 'A valid date (YYYY-MM-DD) and a name are required' });
    }
    res.status(200).json({ holiday: await holidayService.add(date, name, req.user.userId) });
  } catch (error) {
    res.status(500).json({ message: 'Failed to save the holiday', error: error.message });
  }
};

// DELETE /api/timesheet/holidays/:date
exports.removeHoliday = async (req, res) => {
  try {
    if (!isIsoDate(req.params.date)) return res.status(400).json({ message: 'date must be YYYY-MM-DD' });
    await holidayService.remove(req.params.date);
    res.status(200).json({ message: 'Holiday removed' });
  } catch (error) {
    res.status(500).json({ message: 'Failed to remove the holiday', error: error.message });
  }
};

const MAX_RANGE_DAYS = 1100; // about three years
const DAY_MS = 86400000;
const toUtc = (iso) => new Date(`${iso}T00:00:00Z`);

// Working = every day in the period except Sundays
const countWorkingDays = (from, to) => {
  let days = 0;
  for (let time = toUtc(from).getTime(); time <= toUtc(to).getTime(); time += DAY_MS) {
    if (new Date(time).getUTCDay() !== 0) days += 1;
  }
  return days;
};

const summaryPeriod = (query) => {
  const pad = (n) => String(n).padStart(2, '0');
  if (query.from || query.to) {
    const { from, to } = query;
    if (!isIsoDate(from) || !isIsoDate(to)) return { error: 'from and to must be dates (YYYY-MM-DD)' };
    if (to < from) return { error: 'The end date cannot be before the start date' };
    if ((toUtc(to) - toUtc(from)) / DAY_MS > MAX_RANGE_DAYS) return { error: 'Choose a range of 3 years or less' };
    return { from, to };
  }
  const year = parseInt(query.year, 10);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: 'year is required' };
  if (query.month === undefined) return { year, from: `${year}-01-01`, to: `${year}-12-31` };
  const month = parseInt(query.month, 10);
  if (!Number.isInteger(month) || month < 1 || month > 12) return { error: 'month must be between 1 and 12' };
  return { year, month, from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}` };
};

// GET /api/timesheet/summary - per-employee attendance totals for the dashboard, for one of:
//   ?year=&month=      a month
//   ?year=             a whole calendar year
//   ?from=&to=         any date range (YYYY-MM-DD, both included)
exports.getMonthlySummary = async (req, res) => {
  try {
    const period = summaryPeriod(req.query);
    if (period.error) return res.status(400).json({ message: period.error });
    const { year, month, from, to } = period;

    const [allEmployees, summaryByEmployee] = await Promise.all([
      employeeService.list({ status: 'all' }),
      timesheetService.getRangeSummary(from, to)
    ]);
    // Active staff, plus anyone who has since left but has attendance in this period
    const employees = allEmployees.filter((employee) => employee.status === 'active' || summaryByEmployee[employee.id]);

    const workingDays = countWorkingDays(from, to);
    const empty = { presentDays: 0, partialDays: 0, absentDays: 0, leaveDays: 0, workedHours: 0, otHours: 0, leaveEntries: [] };

    const perEmployee = employees.map((employee) => {
      const summary = summaryByEmployee[employee.id] || empty;
      return {
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        firstName: employee.firstName,
        lastName: employee.lastName,
        ...summary,
        // Present = 8 hours, partial = the hours entered
        workingHours: summary.workedHours
      };
    });

    const totals = perEmployee.reduce(
      (sum, row) => ({
        presentDays: sum.presentDays + row.presentDays,
        partialDays: sum.partialDays + row.partialDays,
        absentDays: sum.absentDays + row.absentDays,
        leaveDays: sum.leaveDays + row.leaveDays,
        otHours: sum.otHours + row.otHours,
        workingHours: sum.workingHours + row.workingHours
      }),
      { presentDays: 0, partialDays: 0, absentDays: 0, leaveDays: 0, otHours: 0, workingHours: 0 }
    );

    res.status(200).json({ year, month, from, to, workingDays, employees: perEmployee, totals });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load the attendance summary', error: error.message });
  }
};
