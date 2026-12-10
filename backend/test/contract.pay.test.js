// Employee types: direct (monthly salary) and contract (per day salary).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computePayFor, computeContractPay, getMaxPayableDays, paidDaysFrom } = require('../utils/payroll');
const { validateEmployee } = require('../utils/employeeValidation');
const { validatePayslipInput } = require('../utils/payslipValidation');

test('contract pay = per day salary x days worked + OT at 1/8 of the day rate per hour', () => {
  const result = computeContractPay({ perDaySalary: 800, year: 2026, month: 11, daysPresent: 22.5, otHours: 6 });
  const byCode = Object.fromEntries(result.earnings.map((row) => [row.code, row.amount]));
  assert.equal(byCode.WAGES, 18000);
  assert.equal(byCode.SHIFT, 600);
  assert.equal(result.netSalary, 18600);
});

test('contract staff are paid for Sundays worked; direct staff are capped at working days', () => {
  assert.equal(getMaxPayableDays('contract', 2026, 11), 30);
  assert.equal(getMaxPayableDays('direct', 2026, 11), 25);
  assert.equal(computeContractPay({ perDaySalary: 500, year: 2026, month: 11, daysPresent: 28 }).netSalary, 14000);
  assert.throws(() => computeContractPay({ perDaySalary: 500, year: 2026, month: 11, daysPresent: 31 }));
});

test('the formula follows the employee type, and no type means direct', () => {
  const input = { year: 2026, month: 11, daysPresent: 25, otHours: 0 };
  assert.equal(computePayFor({ fixedMonthlySalary: 25000 }, input).netSalary, 25000);
  assert.equal(computePayFor({ employeeType: 'direct', fixedMonthlySalary: 25000 }, input).netSalary, 25000);
  assert.equal(computePayFor({ employeeType: 'contract', perDaySalary: 700, fixedMonthlySalary: null }, input).netSalary, 17500);
});

test('leave is paid, absent is not', () => {
  // November 2026 has 25 working days: 22 worked (176 hours), 2 on leave, 1 absent
  const attendance = { workedHours: 176, absentDays: 1, leaveEntries: [{ date: '2026-11-03' }, { date: '2026-11-04' }] };
  const { paidDays, paidLeaveDays } = paidDaysFrom(attendance);
  assert.equal(paidLeaveDays, 2);
  assert.equal(paidDays, 24);
  const input = { year: 2026, month: 11, daysPresent: paidDays, otHours: 0 };
  assert.equal(computePayFor({ fixedMonthlySalary: 25000 }, input).netSalary, 24000);
  assert.equal(computePayFor({ employeeType: 'contract', perDaySalary: 800 }, input).netSalary, 19200);
});

test('a leave marked on a Sunday adds no paid day', () => {
  assert.equal(paidDaysFrom({ workedHours: 8, leaveEntries: [{ date: '2026-11-08' }] }).paidDays, 1);
  assert.equal(paidDaysFrom({}).paidDays, 0);
});

const base = { firstName: 'A', lastName: 'B', designation: 'Fitter', dateOfJoining: '2026-01-01' };

test('each type needs its own salary field only', () => {
  assert.deepEqual(validateEmployee({ ...base, employeeType: 'direct', fixedMonthlySalary: 20000, perDaySalary: null }), []);
  assert.deepEqual(validateEmployee({ ...base, employeeType: 'contract', perDaySalary: 700, fixedMonthlySalary: null }), []);
  assert.ok(validateEmployee({ ...base, employeeType: 'contract', fixedMonthlySalary: 20000 }).includes('perDaySalary is required'));
  assert.ok(validateEmployee({ ...base, employeeType: 'direct', perDaySalary: 700 }).includes('fixedMonthlySalary is required'));
  assert.ok(validateEmployee({ ...base, employeeType: 'contract', perDaySalary: 0 }).some((e) => e.includes('perDaySalary must be')));
  assert.ok(validateEmployee({ ...base, employeeType: 'temp', fixedMonthlySalary: 1 }).some((e) => e.includes('employeeType')));
});

test('changing type on an existing employee needs the new salary', () => {
  assert.ok(validateEmployee({ employeeType: 'contract' }, { partial: true }).includes('perDaySalary is required'));
  assert.deepEqual(validateEmployee({ phone: '9840012345' }, { partial: true }), []);
});

test('payslip days limit depends on the type', () => {
  const input = { employeeId: 'x', year: 2026, month: 11, daysPresent: 28, otHours: 0 };
  assert.deepEqual(validatePayslipInput(input, 'contract'), []);
  assert.equal(validatePayslipInput(input, 'direct').length, 1);
});
