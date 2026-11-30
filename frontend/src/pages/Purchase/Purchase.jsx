import { useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { ClipboardList, PackageCheck, FileText, BookOpen, ArrowRight } from 'lucide-react';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import '../../styles/pageStyles/Stock.css';
import '../../styles/pageStyles/Purchase/Purchase.css';

// Purchase landing page: order -> goods receipt -> invoice -> accounting document -> complete
const Purchase = ({ isAdmin = false }) => {
  const navigate = useNavigate();
  const [sidebarExpanded, setSidebarExpanded] = useState(false);

  const modules = [
    { title: 'Purchase Orders', description: 'Order raw materials from a supplier (only materials linked to that supplier)', path: '/purchase/orders', icon: <ClipboardList size={40} strokeWidth={2} /> },
    { title: 'Goods Receipts', description: "Supplier delivery challans received into stock", path: '/purchase/receipts', icon: <PackageCheck size={40} strokeWidth={2} /> },
    { title: 'Purchase Invoices', description: "Supplier invoices, due dates and overdue payments", path: '/purchase/invoices', icon: <FileText size={40} strokeWidth={2} /> },
    { title: 'Accounting Documents', description: 'Journal entries posted for each invoice', path: '/purchase/accounting', icon: <BookOpen size={40} strokeWidth={2} /> }
  ];

  return (
    <div className="stock-container">
      <Sidebar isAdmin={isAdmin} isExpanded={sidebarExpanded} onToggle={setSidebarExpanded} />
      <Navbar title="Purchase" onMenuClick={() => setSidebarExpanded(!sidebarExpanded)} />
      <div className="main-content page-with-navbar">
        <div id="content-wrapper-stock">
          {modules.map((module) => (
            <div key={module.path} className="stock-option-card" onClick={() => navigate(module.path)}>
              <div className="option-icon">{module.icon}</div>
              <h3 className="option-title">{module.title}</h3>
              <p className="option-description">{module.description}</p>
              <div className="option-arrow"><ArrowRight size={20} /></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Purchase;
