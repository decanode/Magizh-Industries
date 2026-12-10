import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import SectionBackNavigation from './src/components/SectionBackNavigation.jsx';
import { useState, useEffect } from 'react';
import AuthPage from './src/pages/Login.jsx';
import Home from './src/pages/home.jsx';
import MasterData from './src/pages/MasterData.jsx';
import EmployeeTime from './src/pages/EmployeeTime.jsx';
import PartyMaster from './src/pages/Parties/PartyMaster.jsx';
import PartyList from './src/pages/Parties/PartyList.jsx';
import PartyForm from './src/pages/Parties/PartyForm.jsx';
import Sales from './src/pages/Sales/Sales.jsx';
import SalesOrderList from './src/pages/Sales/SalesOrderList.jsx';
import SalesOrderForm from './src/pages/Sales/SalesOrderForm.jsx';
import DeliveryForm from './src/pages/Sales/DeliveryForm.jsx';
import DeliveryDetail from './src/pages/Sales/DeliveryDetail.jsx';
import DeliveryList from './src/pages/Sales/DeliveryList.jsx';
import InvoiceList from './src/pages/Sales/InvoiceList.jsx';
import InvoiceDetail from './src/pages/Sales/InvoiceDetail.jsx';
import Stock from './src/pages/Stock.jsx';
import Master from './src/pages/Stock/Master.jsx';
import CreateMaster from './src/pages/Stock/CreateMaster.jsx';
import ChangeMaster from './src/pages/Stock/ChangeMaster.jsx';
import DeleteMaster from './src/pages/Stock/DeleteMaster.jsx';
import ArchivedMaster from './src/pages/Stock/ArchivedMaster.jsx';
import Entry from './src/pages/Stock/Entry.jsx';
import EntryStock from './src/pages/Stock/EntryStock.jsx';
import Report from './src/pages/Stock/Report.jsx';
import Dispatch from './src/pages/Stock/Dispatch.jsx';
import LogTable from './src/pages/Stock/LogTable.jsx';
import FinalData from './src/pages/Stock/FinalData.jsx';
import EmployeeList from './src/pages/Employees/EmployeeList.jsx';
import EmployeeForm from './src/pages/Employees/EmployeeForm.jsx';
import TimesheetDay from './src/pages/Timesheet/TimesheetDay.jsx';
import TimesheetEmployee from './src/pages/Timesheet/TimesheetEmployee.jsx';
import Purchase from './src/pages/Purchase/Purchase.jsx';
import { PurchaseOrderList, ReceiptList, PurchaseInvoiceList, AccountingList } from './src/pages/Purchase/PurchaseLists.jsx';
import PurchaseOrderForm from './src/pages/Purchase/PurchaseOrderForm.jsx';
import GoodsReceiptForm from './src/pages/Purchase/GoodsReceiptForm.jsx';
import { ReceiptDetail, PurchaseInvoiceDetail, AccountingDetail } from './src/pages/Purchase/PurchaseDetails.jsx';
import LendingList from './src/pages/Lending/LendingList.jsx';
import LendingForm from './src/pages/Lending/LendingForm.jsx';
import LendingDetail from './src/pages/Lending/LendingDetail.jsx';
import LendingOutstanding from './src/pages/Lending/LendingOutstanding.jsx';
import BomList from './src/pages/Bom/BomList.jsx';
import BomEditor from './src/pages/Bom/BomEditor.jsx';
import VariantEditor from './src/pages/Bom/VariantEditor.jsx';
import BomUpload from './src/pages/Bom/BomUpload.jsx';
import SupplierPrices from './src/pages/Bom/SupplierPrices.jsx';
import CustomerPrices from './src/pages/Bom/CustomerPrices.jsx';
import Relationships from './src/pages/Bom/Relationships.jsx';
import PriceUpload from './src/pages/Bom/PriceUpload.jsx';
import BomTracker from './src/pages/BomTracker/BomTracker.jsx';
import Dashboard from './src/pages/Dashboard/Dashboard.jsx';
import PayslipList from './src/pages/Payslips/PayslipList.jsx';

// Helper function to decode JWT and get user role
const getUserRole = () => {
  try {
    const user = sessionStorage.getItem('user');
    if (user) {
      const parsedUser = JSON.parse(user);
      return parsedUser.role || 'employee';
    }
    return null;
  } catch (error) {
    console.error('Error parsing user data:', error);
    return null;
  }
};

// Protected Route Component
const ProtectedRoute = ({ children }) => {
  const token = sessionStorage.getItem('token');
  const userRole = getUserRole();

  if (!token || !userRole) {
    return <Navigate to="/login" replace />;
  }

  return children;
};

// Admin-only routes. The backend enforces this too, so this only keeps employees off the screen.
const AdminRoute = ({ children }) => {
  if (getUserRole() !== 'admin') {
    return <Navigate to="/home" replace />;
  }

  return children;
};

function App() {
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    // Check user role on mount and when storage changes
    const checkUserRole = () => {
      const role = getUserRole();
      setIsAdmin(role === 'admin');
    };

    // Initial check
    checkUserRole();

    // Listen for storage changes (login/logout)
    window.addEventListener('storage', checkUserRole);
    
    // Also check on focus (when user returns to tab)
    window.addEventListener('focus', checkUserRole);

    // Set up an interval to periodically check (as a fallback)
    const interval = setInterval(checkUserRole, 1000);

    return () => {
      window.removeEventListener('storage', checkUserRole);
      window.removeEventListener('focus', checkUserRole);
      clearInterval(interval);
    };
  }, []);

  return (
    <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SectionBackNavigation />
      <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route
          path="/home"
          element={
            <ProtectedRoute>
              <Home isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data"
          element={
            <ProtectedRoute>
              <MasterData isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type"
          element={
            <ProtectedRoute>
              <PartyMaster isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type/create"
          element={
            <ProtectedRoute>
              <PartyForm isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type/change"
          element={
            <ProtectedRoute>
              <PartyList isAdmin={isAdmin} mode="change" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type/change/:id"
          element={
            <ProtectedRoute>
              <PartyForm isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type/archived"
          element={
            <ProtectedRoute>
              <PartyList isAdmin={isAdmin} mode="archived" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/master-data/:type/delete"
          element={
            <ProtectedRoute>
              <PartyList isAdmin={isAdmin} mode="delete" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock"
          element={
            <ProtectedRoute>
              <Stock isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/master"
          element={
            <ProtectedRoute>
              <Master isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/create-master"
          element={
            <ProtectedRoute>
              <CreateMaster isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/change-master"
          element={
            <ProtectedRoute>
              <ChangeMaster isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/delete-master"
          element={
            <ProtectedRoute>
              <DeleteMaster isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/archived-master"
          element={
            <ProtectedRoute>
              <ArchivedMaster isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/entry"
          element={
            <ProtectedRoute>
              <Entry isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/entry-stock"
          element={
            <ProtectedRoute>
              <EntryStock isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/report"
          element={
            <ProtectedRoute>
              <Report isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/dispatch"
          element={
            <ProtectedRoute>
              <Dispatch isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/log"
          element={
            <ProtectedRoute>
              <LogTable isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/final-data"
          element={
            <ProtectedRoute>
              <FinalData isAdmin={isAdmin} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <BomList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/products/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <BomEditor isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/products/:sycdCode"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <BomEditor isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/variants/:variantId"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <VariantEditor isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/upload"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <BomUpload isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/supplier-prices"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <SupplierPrices isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/customer-prices"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <CustomerPrices isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/relationships"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <Relationships isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/price-upload"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PriceUpload isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bom/tracker"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <BomTracker isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <Purchase isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/orders"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PurchaseOrderList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/orders/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PurchaseOrderForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/orders/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PurchaseOrderForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/orders/:id/receive"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <GoodsReceiptForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/receipts"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <ReceiptList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/receipts/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <ReceiptDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/invoices"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PurchaseInvoiceList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/invoices/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PurchaseInvoiceDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/accounting"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <AccountingList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchase/accounting/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <AccountingDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/lending"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <LendingList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/lending/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <LendingForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/lending/outstanding"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <LendingOutstanding isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock/lending/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <LendingDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <Sales isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/orders"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <SalesOrderList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/orders/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <SalesOrderForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/orders/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <SalesOrderForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/orders/:orderId/deliveries/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <DeliveryForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/deliveries"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <DeliveryList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/deliveries/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <DeliveryDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/invoices"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <InvoiceList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/sales/invoices/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <InvoiceDetail isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/employee-time"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <EmployeeTime isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/employees"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <EmployeeList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/employees/new"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <EmployeeForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/employees/:id"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <EmployeeForm isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/timesheet"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <TimesheetDay isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/timesheet/employee"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <TimesheetEmployee isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/payslips"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <PayslipList isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <AdminRoute>
                <Dashboard isAdmin={isAdmin} />
              </AdminRoute>
            </ProtectedRoute>
          }
        />
        <Route path="/" element={<Navigate to="/login" replace />} />
      </Routes>
    </Router>
  );
}

export default App;
