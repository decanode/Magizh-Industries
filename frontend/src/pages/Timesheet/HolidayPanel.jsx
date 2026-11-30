import { useState, useEffect, useCallback } from 'react';
import { Trash2, Plus } from 'lucide-react';
import { timesheetApi } from './timesheetApi';

// Extra holidays beyond Sundays. They are greyed out on both timesheet views (attendance can still be entered).
const HolidayPanel = ({ year, onChanged }) => {
  const [holidays, setHolidays] = useState([]);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    timesheetApi(`/holidays?year=${year}`)
      .then((data) => setHolidays(data.holidays))
      .catch((err) => setError(err.message));
  }, [year]);

  useEffect(() => load(), [load]);

  const add = async () => {
    setError('');
    try {
      await timesheetApi('/holidays', { method: 'POST', body: { date, name } });
      setDate('');
      setName('');
      load();
      onChanged?.();
    } catch (err) {
      setError(err.message);
    }
  };

  const remove = async (holidayDate) => {
    setError('');
    try {
      await timesheetApi(`/holidays/${holidayDate}`, { method: 'DELETE' });
      load();
      onChanged?.();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <details className="ts-holiday-panel">
      <summary>Holidays in {year} (besides Sundays)</summary>
      {error && <div className="em-error">{error}</div>}
      <div className="ts-holiday-add">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <input placeholder="Holiday name" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="em-secondary-btn" onClick={add} disabled={!date || !name.trim()}>
          <Plus size={16} /> Add
        </button>
      </div>
      {holidays.length === 0 ? (
        <p className="em-muted">No extra holidays added for {year}.</p>
      ) : (
        <ul className="ts-holiday-list">
          {holidays.map((holiday) => (
            <li key={holiday.date}>
              <span>{holiday.date} - {holiday.name}</span>
              <button type="button" className="ts-icon-btn" aria-label={`Remove ${holiday.name}`} onClick={() => remove(holiday.date)}>
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
};

export default HolidayPanel;
