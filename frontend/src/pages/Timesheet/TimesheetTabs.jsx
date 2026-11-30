import { useNavigate, useLocation } from 'react-router-dom';

// Switches between the two timesheet views: one date for everyone, or one employee for a whole month.
const TimesheetTabs = () => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onEmployeeTab = pathname.startsWith('/timesheet/employee');

  return (
    <div className="em-tabs" role="tablist">
      <button type="button" role="tab" className={`em-tab ${!onEmployeeTab ? 'active' : ''}`} onClick={() => navigate('/timesheet')}>
        By day
      </button>
      <button type="button" role="tab" className={`em-tab ${onEmployeeTab ? 'active' : ''}`} onClick={() => navigate('/timesheet/employee')}>
        By employee
      </button>
    </div>
  );
};

export default TimesheetTabs;
