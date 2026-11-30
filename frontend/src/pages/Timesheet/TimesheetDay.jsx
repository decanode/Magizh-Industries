import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Save, CalendarDays } from 'lucide-react';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import Popup from '../../components/popup';
import TimesheetTabs from './TimesheetTabs';
import HolidayPanel from './HolidayPanel';
import { timesheetApi, STATUS_OPTIONS, todayIso, FULL_DAY_HOURS, DEFAULT_PARTIAL_HOURS } from './timesheetApi';
import '../../styles/pageStyles/Employees/EmployeeList.css';
import '../../styles/pageStyles/Timesheet/Timesheet.css';

const toRow = (employee, isHoliday) => ({
  employeeId: employee.employeeId,
  employeeCode: employee.employeeCode,
  firstName: employee.firstName,
  lastName: employee.lastName,
  // Working days default to present so the admin only touches the exceptions. Holidays start empty.
  status: employee.entry?.status || (isHoliday ? '' : 'present'),
  hadEntry: Boolean(employee.entry),
  dirty: false,
  hours: employee.entry?.status === 'partial' ? String(employee.entry.workedHours ?? '') : '',
  otHours: String(employee.entry?.otHours ?? 0),
  note: employee.entry?.note || ''
});

const TimesheetDay = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [isHoliday, setIsHoliday] = useState(false);
  const [holidayName, setHolidayName] = useState('');
  const [payslipExists, setPayslipExists] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');

  const load = useCallback((forDate, keepMessage = false) => {
    setLoading(true);
    if (!keepMessage) setSavedMessage('');
    timesheetApi(`/day/${forDate}`)
      .then((data) => {
        setIsHoliday(data.isHoliday);
        setHolidayName(data.holidayName);
        setPayslipExists(data.payslipExists);
        setRows(data.employees.map((employee) => toRow(employee, data.isHoliday)));
        setError('');
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => load(date), [date, load]);

  const updateRow = (employeeId, field, value) =>
    setRows((current) =>
      current.map((row) => {
        if (row.employeeId !== employeeId) return row;
        const updated = { ...row, [field]: value, dirty: true };
        if (field === 'status') {
          if (value !== 'present') updated.otHours = '0';
          if (value === 'partial' && !updated.hours) updated.hours = DEFAULT_PARTIAL_HOURS;
        }
        return updated;
      })
    );

  // On a working day every row is saved. On a holiday only rows the admin filled in (or that already had an entry).
  const rowsToSave = rows.filter((row) => row.status && (!isHoliday || row.dirty || row.hadEntry));

  // A partial day must have hours above 0 and below a full day, otherwise it can't be saved.
  const badPartials = rowsToSave.filter(
    (row) => row.status === 'partial' && !(Number(row.hours) > 0 && Number(row.hours) < FULL_DAY_HOURS)
  );

  const doSave = async () => {
    setConfirmOpen(false);
    setSaving(true);
    setError('');
    setSavedMessage('');
    try {
      await timesheetApi(`/day/${date}`, {
        method: 'POST',
        body: {
          entries: rowsToSave.map((row) => ({
            employeeId: row.employeeId,
            status: row.status,
            hours: row.status === 'partial' ? Number(row.hours) : undefined,
            otHours: Number(row.otHours) || 0,
            note: row.note
          }))
        }
      });
      setSavedMessage('Saved.');
      load(date, true);
    } catch (err) {
      setError(err.errors?.length > 0 ? err.errors.join('; ') : err.message);
    } finally {
      setSaving(false);
    }
  };

  // A payslip already exists for this month: warn, then let the admin carry on.
  const handleSave = () => (payslipExists ? setConfirmOpen(true) : doSave());

  const openEmployeeMonth = (employeeId) => {
    const [year, month] = date.split('-');
    navigate(`/timesheet/employee?employee=${employeeId}&year=${Number(year)}&month=${Number(month)}`);
  };

  return (
    <div className="em-container">
      <Sidebar isAdmin={isAdmin} isExpanded={sidebarExpanded} onToggle={setSidebarExpanded} />
      <Navbar title="Timesheet" onMenuClick={() => setSidebarExpanded(!sidebarExpanded)} />

      <div className="em-content page-with-navbar">
        <div className="em-wrapper">
          <TimesheetTabs />

          <div className="em-toolbar">
            <label className="ts-date-label">
              Date
              <input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
            </label>
            <button type="button" className="em-primary-btn" onClick={handleSave} disabled={saving || loading || rowsToSave.length === 0 || badPartials.length > 0}>
              <Save size={18} />
              {saving ? 'Saving...' : 'Save day'}
            </button>
          </div>

          {error && <div className="em-error">{error}</div>}
          {savedMessage && <div className="ts-saved">{savedMessage}</div>}
          {badPartials.length > 0 && (
            <div className="em-error">
              Enter partial hours above 0 and below {FULL_DAY_HOURS} for: {badPartials.map((row) => `${row.firstName} ${row.lastName}`).join(', ')}
            </div>
          )}
          {isHoliday && !loading && (
            <div className="ts-holiday-note">
              {holidayName || 'Holiday'} - greyed out. Leave it blank, or mark only the people who worked.
            </div>
          )}
          {payslipExists && !loading && (
            <div className="ts-warning">A payslip already exists for this month. Changing attendance may change it.</div>
          )}

          {loading ? (
            <p className="em-muted">Loading...</p>
          ) : rows.length === 0 ? (
            <p className="em-muted">No active employees to mark.</p>
          ) : (
            <div className="em-table-wrap">
              <table className="em-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Hours</th>
                    <th>OT hours</th>
                    <th>Note</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.employeeId} className={isHoliday ? 'ts-holiday-row' : ''}>
                      <td className="em-code">{row.employeeCode}</td>
                      <td>{`${row.firstName} ${row.lastName}`}</td>
                      <td>
                        <div className="ts-status-group" role="radiogroup">
                          {STATUS_OPTIONS.map((option) => (
                            <button
                              key={option.value}
                              type="button"
                              className={`ts-status-btn ts-${option.value} ${row.status === option.value ? 'active' : ''}`}
                              onClick={() => updateRow(row.employeeId, 'status', option.value)}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td>
                        {row.status === 'partial' ? (
                          <input
                            className={`ts-ot-input ${badPartials.includes(row) ? 'ts-input-invalid' : ''}`}
                            inputMode="decimal"
                            value={row.hours}
                            onChange={(e) => updateRow(row.employeeId, 'hours', e.target.value)}
                            aria-label="Partial hours"
                          />
                        ) : row.status === 'present' ? (
                          <span className="em-muted">{FULL_DAY_HOURS}</span>
                        ) : null}
                      </td>
                      <td>
                        <input
                          className="ts-ot-input"
                          inputMode="decimal"
                          value={row.otHours}
                          disabled={row.status !== 'present'}
                          onChange={(e) => updateRow(row.employeeId, 'otHours', e.target.value)}
                        />
                      </td>
                      <td>
                        {row.status && row.status !== 'present' && (
                          <input
                            className="ts-note-input"
                            placeholder="Reason (optional)"
                            value={row.note}
                            onChange={(e) => updateRow(row.employeeId, 'note', e.target.value)}
                          />
                        )}
                      </td>
                      <td>
                        <button type="button" className="ts-link-btn" onClick={() => openEmployeeMonth(row.employeeId)}>
                          <CalendarDays size={15} /> Month
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <HolidayPanel year={Number(date.slice(0, 4))} onChanged={() => load(date, true)} />
        </div>
      </div>

      <Popup
        isOpen={confirmOpen}
        type="warning"
        title="Payslip already generated"
        message="A payslip already exists for this month. Changing attendance may change it. Do you want to save anyway?"
        confirmText="Save anyway"
        cancelText="Cancel"
        onClose={() => setConfirmOpen(false)}
        onConfirm={doSave}
      />
    </div>
  );
};

export default TimesheetDay;
