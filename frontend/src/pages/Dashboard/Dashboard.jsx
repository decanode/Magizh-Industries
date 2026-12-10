import { useState, useEffect } from 'react';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import { timesheetApi } from '../Timesheet/timesheetApi';
import '../../styles/pageStyles/Employees/EmployeeList.css';
import '../../styles/pageStyles/Timesheet/Timesheet.css';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const now = new Date();

const VIEWS = [
  { value: 'month', label: 'Monthly' },
  { value: 'year', label: 'Yearly' },
  { value: 'range', label: 'Date range' }
];

const pad = (n) => String(n).padStart(2, '0');
const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const showDate = (iso) => iso.split('-').reverse().join('-');

const Dashboard = ({ isAdmin = false }) => {
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [view, setView] = useState('month');
  const [from, setFrom] = useState(isoDate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(isoDate(now));
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const rangeProblem = view === 'range' && (!from || !to) ? 'Choose both dates' : view === 'range' && to < from ? 'The end date cannot be before the start date' : '';
  const periodName = view === 'month' ? 'this month' : view === 'year' ? 'this year' : 'in this period';

  useEffect(() => {
    if (rangeProblem) {
      setSummary(null);
      setError(rangeProblem);
      setLoading(false);
      return undefined;
    }
    let cancelled = false; // a slower earlier request must not overwrite a newer one
    const query = view === 'month' ? `year=${year}&month=${month}` : view === 'year' ? `year=${year}` : `from=${from}&to=${to}`;
    setLoading(true);
    timesheetApi(`/summary?${query}`)
      .then((data) => {
        if (cancelled) return;
        setSummary(data);
        setError('');
      })
      .catch((err) => {
        if (cancelled) return;
        setSummary(null);
        setError(err.message);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [view, year, month, from, to, rangeProblem]);

  const allLeaveEntries =
    summary?.employees.flatMap((employee) =>
      employee.leaveEntries.map((entry) => ({ ...entry, employeeCode: employee.employeeCode, name: `${employee.firstName} ${employee.lastName}` }))
    ) || [];
  allLeaveEntries.sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div className="em-container">
      <Sidebar isAdmin={isAdmin} isExpanded={sidebarExpanded} onToggle={setSidebarExpanded} />
      <Navbar title="Dashboard" onMenuClick={() => setSidebarExpanded(!sidebarExpanded)} />

      <div className="em-content page-with-navbar">
        <div className="em-wrapper">
          <div className="em-toolbar">
            <div className="em-tabs" role="tablist">
              {VIEWS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={view === item.value}
                  className={`em-tab ${view === item.value ? 'active' : ''}`}
                  onClick={() => setView(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {view === 'month' && (
              <select className="ts-month-select" value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month">
                {MONTH_NAMES.map((name, index) => (
                  <option key={name} value={index + 1}>{name}</option>
                ))}
              </select>
            )}
            {view !== 'range' && (
              <input type="number" className="ts-year-input" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" />
            )}
            {view === 'range' && (
              <>
                <label className="ts-date-label">
                  From
                  <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="ts-date-label">
                  To
                  <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
                </label>
              </>
            )}
          </div>

          {error && <div className="em-error">{error}</div>}

          {loading ? (
            <p className="em-muted">Loading...</p>
          ) : (
            summary && (
              <>
                <p className="em-muted">Showing {showDate(summary.from)} to {showDate(summary.to)}</p>
                <div className="ts-stat-row">
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.workingDays}</span>
                    <span className="ts-stat-label">Working days {periodName}</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.presentDays}</span>
                    <span className="ts-stat-label">Total present-days</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.partialDays}</span>
                    <span className="ts-stat-label">Total partial-days</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.absentDays}</span>
                    <span className="ts-stat-label">Total absent-days</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.leaveDays}</span>
                    <span className="ts-stat-label">Total leave-days</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.workingHours}</span>
                    <span className="ts-stat-label">Total working hours</span>
                  </div>
                  <div className="ts-stat-card">
                    <span className="ts-stat-value">{summary.totals.otHours}</span>
                    <span className="ts-stat-label">Total OT hours</span>
                  </div>
                </div>

                <div className="em-table-wrap">
                  <table className="em-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Name</th>
                        <th>Present</th>
                        <th>Partial</th>
                        <th>Absent</th>
                        <th>Leave</th>
                        <th>Working hours</th>
                        <th>OT hours</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.employees.map((employee) => (
                        <tr key={employee.employeeId}>
                          <td className="em-code">{employee.employeeCode}</td>
                          <td>{`${employee.firstName} ${employee.lastName}`}</td>
                          <td>{employee.presentDays}</td>
                          <td>{employee.partialDays}</td>
                          <td>{employee.absentDays}</td>
                          <td>{employee.leaveDays}</td>
                          <td>{employee.workingHours}</td>
                          <td>{employee.otHours}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <section className="em-section">
                  <h3>Leave history</h3>
                  {allLeaveEntries.length === 0 ? (
                    <p className="em-muted">No leave recorded {periodName}.</p>
                  ) : (
                    <ul className="ts-leave-list">
                      {allLeaveEntries.map((entry, index) => (
                        <li key={index}>
                          <span className="em-code">{entry.date}</span> — {entry.name} ({entry.employeeCode})
                          {entry.note ? ` — ${entry.note}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
