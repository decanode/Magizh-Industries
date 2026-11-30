import { useState } from 'react';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import '../../styles/pageStyles/Employees/EmployeeList.css';
import '../../styles/pageStyles/Employees/EmployeeForm.css';
import '../../styles/pageStyles/Bom/Bom.css';

// The page frame every BOM screen shares: sidebar, navbar and the centred content column
export const BomShell = ({ isAdmin = false, title, children }) => {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="em-container">
      <Sidebar isAdmin={isAdmin} isExpanded={expanded} onToggle={setExpanded} />
      <Navbar title={title} onMenuClick={() => setExpanded(!expanded)} />
      <div className="em-content page-with-navbar">
        <div className="em-wrapper">{children}</div>
      </div>
    </div>
  );
};

// A red message box with an optional bullet list of server-side problems
export const ErrorBox = ({ message, errors = [], children }) => {
  if (!message && errors.length === 0) return null;
  return (
    <div className="em-error" role="alert">
      {message}
      {errors.length > 0 && (
        <ul>
          {errors.map((item, index) => (
            <li key={index}>{typeof item === 'string' ? item : item.row ? `Row ${item.row}: ${item.message}` : item.message}</li>
          ))}
        </ul>
      )}
      {children}
    </div>
  );
};
