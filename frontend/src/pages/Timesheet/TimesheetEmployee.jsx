import { useState, useEffect, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Save, CheckCheck, ChevronRight } from 'lucide-react';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import Popup from '../../components/popup';
import TimesheetTabs from './TimesheetTabs';
import HolidayPanel from './HolidayPanel';
import { timesheetApi, STATUS_OPTIONS, todayIso, FULL_DAY_HOURS, DEFAULT_PARTIAL_HOURS } from './timesheetApi';
import { employeeApiForPayslips, MONTH_NAMES } from '../Payslips/payslipApi';
import '../../styles/pageStyles/Employees/EmployeeList.css';
import '../../styles/pageStyles/Timesheet/Timesheet.css';

// The calendar starts on Monday.
const CAL_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATUS_LABELS = { present: 'Present', partial: 'Partial', absent: 'Absent', leave: 'Leave' };
const formatLong = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// Unsaved working days start as Present (the admin only touches exceptions). Holidays and future days start empty.
const toRow = (day, today) => {
  const future = day.date > today;
  const hadEntry = Boolean(day.entry);
  return {
    date: day.date,
    isHoliday: day.isHoliday,
    holidayName: day.holidayName,
    future,
    hadEntry,
    dirty: false,
    status: day.entry?.status || (day.isHoliday || future ? '' : 'present'),
    hours: day.entry?.status === 'partial' ? String(day.entry.workedHours ?? '') : '',
    otHours: String(day.entry?.otHours ?? 0),
    note: day.entry?.note || ''
  };
};

const TimesheetEmployee = ({ isAdmin = false }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const now = new Date();
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [employeeId, setEmployeeId] = useState(searchParams.get('employee') || '');
  const [year, setYear] = useState(Number(searchParams.get('year')) || now.getFullYear());
  const [month, setMonth] = useState(Number(searchParams.get('month')) || now.getMonth() + 1);
  const [rows, setRows] = useState([]);
  const [payslipExists, setPayslipExists] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [holidayVersion, setHolidayVersion] = useState(0);
  const [selectedDate, setSelectedDate] = useState(null);

  useEffect(() => {
    employeeApiForPayslips('?status=active&pageSize=50')
      .then((data) => setEmployees(data.employees))
      .catch((err) => setError(err.message));
  }, []);

  const load = useCallback(() => {
    if (!employeeId) {
      setRows([]);
      return;
    }
    setLoading(true);
    setSavedMessage('');
    timesheetApi(`/employee/${employeeId}/month/${year}/${month}`)
      .then((data) => {
        const today = todayIso();
        setRows(data.days.map((day) => toRow(day, today)));
        setPayslipExists(data.payslipExists);
        setError('');
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [employeeId, year, month]);

  // holidayVersion reloads the month after the holiday list changes
  useEffect(() => load(), [load, holidayVersion]);

  useEffect(() => {
    if (employeeId) setSearchParams({ employee: employeeId, year: String(year), month: String(month) }, { replace: true });
  }, [employeeId, year, month, setSearchParams]);

  const updateRow = (date, field, value) =>
    setRows((current) =>
      current.map((row) => {
        if (row.date !== date) return row;
        const updated = { ...row, [field]: value, dirty: true };
        if (field === 'status') {
          if (value !== 'present') updated.otHours = '0';
          if (value === 'partial' && !updated.hours) updated.hours = DEFAULT_PARTIAL_HOURS;
        }
        return updated;
      })
    );

  const markAllPresent = () =>
    setRows((current) =>
      current.map((row) =>
        row.isHoliday || row.future || row.status === 'present' ? row : { ...row, status: 'present', otHours: '0', dirty: true }
      )
    );

  // Only days the admin changed, plus working days that were never saved (they show as Present by default).
  const toSave = useMemo(() => rows.filter((row) => row.status && (row.dirty || !row.hadEntry)), [rows]);
  // A partial day must have hours above 0 and below a full day, otherwise it can't be saved.
  const badPartials = toSave.filter(
    (row) => row.status === 'partial' && !(Number(row.hours) > 0 && Number(row.hours) < FULL_DAY_HOURS)
  );
  const changedCount = rows.filter((row) => row.dirty).length;

  const totals = useMemo(
    () =>
      rows.reduce(
        (sum, row) => ({
          present: sum.present + (row.status === 'present' ? 1 : 0),
          partial: sum.partial + (row.status === 'partial' ? 1 : 0),
          worked: sum.worked + (row.status === 'present' ? FULL_DAY_HOURS : row.status === 'partial' ? Number(row.hours) || 0 : 0),
          absent: sum.absent + (row.status === 'absent' ? 1 : 0),
          leave: sum.leave + (row.status === 'leave' ? 1 : 0),
          ot: sum.ot + (row.status === 'present' ? Number(row.otHours) || 0 : 0)
        }),
        { present: 0, partial: 0, worked: 0, absent: 0, leave: 0, ot: 0 }
      ),
    [rows]
  );

  const doSave = async () => {
    setConfirmOpen(false);
    setSaving(true);
    setError('');
    setSavedMessage('');
    try {
      await timesheetApi(`/employee/${employeeId}/month/${year}/${month}`, {
        method: 'POST',
        body: {
          days: toSave.map((row) => ({
            date: row.date,
            status: row.status,
            hours: row.status === 'partial' ? Number(row.hours) : undefined,
            otHours: Number(row.otHours) || 0,
            note: row.note
          }))
        }
      });
      setSavedMessage(`Saved ${toSave.length} day${toSave.length === 1 ? '' : 's'}.`);
      load();
    } catch (err) {
      setError(err.errors?.length > 0 ? err.errors.join('; ') : err.message);
    } finally {
      setSaving(false);
    }
  };

  // A payslip already exists for this month: warn, then let the admin carry on.
  const handleSave = () => (payslipExists ? setConfirmOpen(true) : doSave());

  // Empty cells before the 1st so it lands under the right weekday (Monday = 0).
  const leadingBlanks = rows.length ? (new Date(`${rows[0].date}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;

  const selectedRow = rows.find((row) => row.date === selectedDate);
  const goToNextDay = () => {
    const next = rows.find((row) => row.date > selectedDate && !row.future);
    if (next) setSelectedDate(next.date);
  };

  const selected = employees.find((employee) => employee.id === employeeId);

  return (
    <div className="em-container">
      <Sidebar isAdmin={isAdmin} isExpanded={sidebarExpanded} onToggle={setSidebarExpanded} />
      <Navbar title="Timesheet" onMenuClick={() => setSidebarExpanded(!sidebarExpanded)} />

      <div className="em-content page-with-navbar">
        <div className="em-wrapper">
          <TimesheetTabs />

          <div className="em-toolbar">
            <label className="ts-date-label">
              Employee
              <select className="ts-month-select" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">Select employee</option>
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {employee.employeeCode} - {employee.firstName} {employee.lastName}
                  </option>
                ))}
              </select>
            </label>
            <label className="ts-date-label">
              Month
              <select className="ts-month-select" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {MONTH_NAMES.map((name, index) => (
                  <option key={name} value={index + 1}>{name}</option>
                ))}
              </select>
            </label>
            <input className="ts-year-input" type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" />
            <button type="button" className="em-secondary-btn" onClick={markAllPresent} disabled={!employeeId || loading}>
              <CheckCheck size={18} /> Mark all Present
            </button>
            <button type="button" className="em-primary-btn" onClick={handleSave} disabled={!employeeId || loading || saving || toSave.length === 0 || badPartials.length > 0}>
              <Save size={18} />
              {saving ? 'Saving...' : 'Save month'}
            </button>
          </div>

          {error && <div className="em-error">{error}</div>}
          {savedMessage && <div className="ts-saved">{savedMessage}</div>}
          {badPartials.length > 0 && (
            <div className="em-error">
              Enter partial hours above 0 and below {FULL_DAY_HOURS} for: {badPartials.map((row) => row.date.split('-').reverse().join('-')).join(', ')}
            </div>
          )}
          {employeeId && payslipExists && (
            <div className="ts-warning">A payslip already exists for this month. Changing attendance may change it.</div>
          )}

          {!employeeId ? (
            <p className="em-muted">Pick an employee to see and edit their whole month.</p>
          ) : loading ? (
            <p className="em-muted">Loading...</p>
          ) : (
            <>
              <div className="ts-stat-row">
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.present}</span><span className="ts-stat-label">Present</span></div>
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.partial}</span><span className="ts-stat-label">Partial</span></div>
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.worked}</span><span className="ts-stat-label">Hours worked</span></div>
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.absent}</span><span className="ts-stat-label">Absent</span></div>
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.leave}</span><span className="ts-stat-label">Leave</span></div>
                <div className="ts-stat-card"><span className="ts-stat-value">{totals.ot}</span><span className="ts-stat-label">OT hours</span></div>
              </div>

              <p className="em-muted">
                {selected ? `${selected.firstName} ${selected.lastName}` : ''} - {MONTH_NAMES[month - 1]} {year}
                {changedCount > 0 ? ` - ${changedCount} unsaved change${changedCount === 1 ? '' : 's'}` : ''}
              </p>

              <div className="ts-cal-layout">
                <div className="ts-cal-scroll">
                  <div className="ts-cal">
                    {CAL_HEADERS.map((name) => (
                      <div key={name} className="ts-cal-head">{name}</div>
                    ))}
                    {Array.from({ length: leadingBlanks }, (_, i) => (
                      <div key={`blank-${i}`} className="ts-cal-blank" />
                    ))}
                    {rows.map((row) => (
                      <button
                        key={row.date}
                        type="button"
                        disabled={row.future}
                        onClick={() => setSelectedDate(row.date)}
                        className={`ts-tile ${row.status ? `ts-tile-${row.status}` : 'ts-tile-empty'} ${row.isHoliday ? 'ts-tile-holiday' : ''} ${row.dirty ? 'ts-tile-dirty' : ''} ${selectedDate === row.date ? 'ts-tile-selected' : ''}`}
                      >
                        <span className="ts-tile-day">{Number(row.date.slice(8))}</span>
                        <span className="ts-tile-status">
                          {row.status ? STATUS_LABELS[row.status] : row.isHoliday ? row.holidayName || 'Holiday' : ''}
                        </span>
                        {row.status === 'present' && Number(row.otHours) > 0 && <span className="ts-tile-ot">OT {row.otHours}h</span>}
                        {row.status === 'partial' && <span className="ts-tile-ot">{Number(row.hours) || 0}h</span>}
                        {(row.status === 'absent' || row.status === 'leave') && row.note && <span className="ts-tile-ot">Note</span>}
                      </button>
                    ))}
                  </div>
                  <div className="ts-legend">
                    <span><i className="ts-dot ts-dot-present" /> Present</span>
                    <span><i className="ts-dot ts-dot-partial" /> Partial (hours)</span>
                    <span><i className="ts-dot ts-dot-absent" /> Absent</span>
                    <span><i className="ts-dot ts-dot-leave" /> Leave</span>
                    <span><i className="ts-dot ts-dot-empty" /> Not marked / holiday</span>
                  </div>
                </div>

                <aside className="ts-edit-panel">
                  {selectedRow ? (
                    <>
                      <h3>{formatLong(selectedRow.date)}</h3>
                      {selectedRow.isHoliday && <div className="ts-holiday-tag ts-panel-tag">{selectedRow.holidayName || 'Holiday'}</div>}
                      <div className="ts-panel-label">Status</div>
                      <div className="ts-panel-status">
                        {STATUS_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className={`ts-panel-btn ts-${option.value} ${selectedRow.status === option.value ? 'active' : ''}`}
                            onClick={() => updateRow(selectedRow.date, 'status', option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                      {selectedRow.status === 'partial' && (
                        <>
                          <div className="ts-panel-label">Hours worked (less than {FULL_DAY_HOURS})</div>
                          <input
                            className={`ts-panel-input ${badPartials.includes(selectedRow) ? 'ts-input-invalid' : ''}`}
                            inputMode="decimal"
                            value={selectedRow.hours}
                            onChange={(e) => updateRow(selectedRow.date, 'hours', e.target.value)}
                          />
                        </>
                      )}
                      {selectedRow.status === 'present' && (
                        <>
                          <div className="ts-panel-label">Overtime (hours) - a full day counts as {FULL_DAY_HOURS} hours</div>
                          <input
                            className="ts-panel-input"
                            inputMode="decimal"
                            value={selectedRow.otHours}
                            onChange={(e) => updateRow(selectedRow.date, 'otHours', e.target.value)}
                          />
                        </>
                      )}
                      {(selectedRow.status === 'absent' || selectedRow.status === 'leave' || selectedRow.status === 'partial') && (
                        <>
                          <div className="ts-panel-label">Note (optional)</div>
                          <input
                            className="ts-panel-input"
                            placeholder="Reason"
                            value={selectedRow.note}
                            onChange={(e) => updateRow(selectedRow.date, 'note', e.target.value)}
                          />
                        </>
                      )}
                      <button type="button" className="em-secondary-btn ts-panel-next" onClick={goToNextDay}>
                        Next day <ChevronRight size={16} />
                      </button>
                    </>
                  ) : (
                    <p className="em-muted">Click a day to mark it. Colours show Present, Absent or Leave.</p>
                  )}
                </aside>
              </div>
            </>
          )}

          <HolidayPanel year={year} onChanged={() => setHolidayVersion((v) => v + 1)} />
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

export default TimesheetEmployee;
