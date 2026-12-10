// Where the Back button should lead from each page of the Employee and Time section: one level up, never to
// whatever page happened to be visited earlier.
//   Home > Employee and Time > Employees / Timesheet / Payslips / Dashboard > one employee
const PARENTS = [
  [/^\/employee-time$/, '/home'],
  [/^\/(employees|payslips|dashboard)$/, '/employee-time'],
  [/^\/timesheet(\/employee)?$/, '/employee-time'],
  [/^\/employees\/[^/]+$/, '/employees']
];

export const parentOf = (path) => PARENTS.find(([pattern]) => pattern.test(path))?.[1] || null;

// The page to show instead, or null to leave the browser's own behaviour alone.
// from / to are paths; wentBack is true when the browser moved backwards in history.
export const backTarget = (from, to, wentBack) => {
  if (!wentBack || from === to) return null;
  const parent = parentOf(from);
  return parent && parent !== to ? parent : null;
};
