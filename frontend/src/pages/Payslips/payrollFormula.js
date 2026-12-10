// Mirrors backend/utils/payroll.js exactly, so the generate panel can recompute live as the admin
// types without a server round trip. The server independently recomputes the same way at save time -
// this copy is only for display, never trusted for what gets stored. Keep both files in sync.

const BASIC_SHARE = 0.5;
const CONVEYANCE_SHARE = 0.25;
const SPECIAL_ALLOWANCE_SHARE = 0.25;
const STANDARD_HOURS_PER_DAY = 8;

// Working days = days in the month - the number of Sundays in it
export const getWorkingDaysInMonth = (year, month) => {
  const daysInMonth = new Date(year, month, 0).getDate();
  let sundays = 0;
  for (let day = 1; day <= daysInMonth; day += 1) {
    if (new Date(year, month - 1, day).getDay() === 0) sundays += 1;
  }
  return daysInMonth - sundays;
};

const roundRupees = (amount) => Math.round(amount);

// Contract: per day salary x days worked, plus overtime at (per day salary / 8) per hour
const computeContractPay = ({ perDaySalary, year, month, daysPresent, otHours }) => {
  const daysInMonth = new Date(year, month, 0).getDate();
  const valid =
    Number.isFinite(perDaySalary) && perDaySalary > 0 &&
    Number.isFinite(daysPresent) && daysPresent >= 0 && daysPresent <= daysInMonth &&
    Number.isFinite(otHours) && otHours >= 0;
  if (!valid) return null;

  const earnings = [
    { code: 'WAGES', name: 'Daily Wages', amount: roundRupees(perDaySalary * daysPresent) },
    { code: 'SHIFT', name: 'Shift Allowance (OT)', amount: roundRupees((perDaySalary / STANDARD_HOURS_PER_DAY) * otHours) }
  ];
  const deductions = [{ code: 'TDS', name: 'TDS', amount: 0 }];
  const totalEarnings = earnings.reduce((sum, row) => sum + row.amount, 0);
  const totalDeductions = deductions.reduce((sum, row) => sum + row.amount, 0);

  return {
    workingDays: getWorkingDaysInMonth(year, month),
    earnings,
    deductions,
    totalEarnings,
    totalDeductions,
    employerPfContribution: 0,
    netSalary: totalEarnings - totalDeductions
  };
};

export const computeMonthlyPay = ({ employeeType, fixedMonthlySalary, perDaySalary, year, month, daysPresent, otHours }) => {
  if (employeeType === 'contract') return computeContractPay({ perDaySalary, year, month, daysPresent, otHours });
  const workingDays = getWorkingDaysInMonth(year, month);
  const valid =
    Number.isFinite(fixedMonthlySalary) &&
    fixedMonthlySalary > 0 &&
    Number.isFinite(daysPresent) &&
    daysPresent >= 0 &&
    daysPresent <= workingDays &&
    Number.isFinite(otHours) &&
    otHours >= 0;

  if (!valid) {
    return null;
  }

  const presenceRatio = daysPresent / workingDays;
  const dayRate = fixedMonthlySalary / workingDays;
  const perHourRate = dayRate / STANDARD_HOURS_PER_DAY;

  const earnings = [
    { code: 'BASIC', name: 'Basic Salary', amount: roundRupees(fixedMonthlySalary * BASIC_SHARE * presenceRatio) },
    { code: 'DA', name: 'Dearness Allowance', amount: 0 },
    { code: 'CONVEYANCE', name: 'Conveyance', amount: roundRupees(fixedMonthlySalary * CONVEYANCE_SHARE * presenceRatio) },
    { code: 'SPECIAL', name: 'Special Allowance', amount: roundRupees(fixedMonthlySalary * SPECIAL_ALLOWANCE_SHARE * presenceRatio) },
    { code: 'SHIFT', name: 'Shift Allowance', amount: roundRupees(perHourRate * otHours) }
  ];
  const deductions = [{ code: 'TDS', name: 'TDS', amount: 0 }];

  const totalEarnings = earnings.reduce((sum, row) => sum + row.amount, 0);
  const totalDeductions = deductions.reduce((sum, row) => sum + row.amount, 0);

  return {
    workingDays,
    earnings,
    deductions,
    totalEarnings,
    totalDeductions,
    employerPfContribution: 0,
    netSalary: totalEarnings - totalDeductions
  };
};
