import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import Sidebar from '../../components/Sidebar';
import Navbar from '../../components/Navbar';
import { Dropdown } from 'rsuite';
import 'rsuite/dist/rsuite.min.css';
import { StatusMessage } from '../../components/popup';
import '../../styles/pageStyles/Stock/EntryStock.css';
import '../../styles/pageStyles/Bom/EntryVariant.css';

const EntryStock = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const material = location.state?.material;

  const [formData, setFormData] = useState({
    quantity: '',
    entryType: '',
    variantId: ''
  });

  const [errors, setErrors] = useState({
    quantity: false,
    entryType: false,
    variantId: false
  });

  // Final Materials can have several variants, each with its own stock. { hasVariants, variants: [{variantId,label,balance}], unassigned }
  const [variantInfo, setVariantInfo] = useState({ hasVariants: false, variants: [], unassigned: 0 });
  const [submitting, setSubmitting] = useState(false);

  const [showRequiredError, setShowRequiredError] = useState(false);
  const [showInsufficientStockError, setShowInsufficientStockError] = useState(false);
  const [currentBalance, setCurrentBalance] = useState(0);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [showSuccessPopup, setShowSuccessPopup] = useState(false);

  // Store the original decimal value when switching between units
  const [originalQuantity, setOriginalQuantity] = useState('');

  const handleMenuClick = () => {
    setSidebarExpanded(!sidebarExpanded);
  };

  // Redirect if no material data
  useEffect(() => {
    if (!material) {
      navigate('/stock/entry');
    } else {
      fetchCurrentBalance();
      fetchVariants();
    }
  }, [material, navigate]);

  // Only Final Materials have variants. If this fails (or the material has none) the screen behaves exactly as before.
  const fetchVariants = async () => {
    if (!material || material.materialFlow !== 'FIN') return;
    try {
      const token = sessionStorage.getItem('token');
      const response = await fetch(`${import.meta.env.VITE_API_URL}/stock/variants/${encodeURIComponent(material.materialCode)}`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
      });
      if (!response.ok) return;
      const data = await response.json();
      setVariantInfo({
        hasVariants: Boolean(data.hasVariants) && Array.isArray(data.variants) && data.variants.length > 0,
        variants: Array.isArray(data.variants) ? data.variants : [],
        unassigned: Number(data.unassigned) || 0
      });
    } catch (error) {
      console.error('Error fetching variants:', error);
    }
  };

  // Stock available to take out: the chosen BOM's balance for Final Materials with BOMs, otherwise the material's balance
  const balanceFor = (variantId) => {
    if (!variantInfo.hasVariants) return currentBalance;
    const found = variantInfo.variants.find((item) => item.variantId === variantId);
    return found ? Number(found.balance) || 0 : 0;
  };

  const handleVariantChange = (variantId) => {
    setFormData(prev => ({ ...prev, variantId }));
    setErrors(prev => ({ ...prev, variantId: false }));
    if (formData.entryType === 'Debit') {
      setShowInsufficientStockError((parseFloat(formData.quantity) || 0) > balanceFor(variantId));
    }
  };

  const fetchCurrentBalance = async () => {
    if (!material) return;
    
    setLoadingBalance(true);
    try {
      const token = sessionStorage.getItem('token');
      const response = await fetch(`${import.meta.env.VITE_API_URL}/stock/entries`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.ok) {
        const data = await response.json();
        const entries = data.data || [];
        
        // Calculate balance for this material
        let balance = 0;
        entries.forEach(entry => {
          if (entry.materialCode === material.materialCode) {
            if (entry.entryType === 'Credit') {
              balance += parseFloat(entry.quantity || 0);
            } else if (entry.entryType === 'Debit') {
              balance -= parseFloat(entry.quantity || 0);
            }
          }
        });
        
        setCurrentBalance(balance);
      }
    } catch (error) {
      console.error('Error fetching current balance:', error);
    } finally {
      setLoadingBalance(false);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;

    // Validate quantity to allow only numbers and decimals
    if (name === 'quantity') {
      if (value !== '' && !/^\d*\.?\d*$/.test(value)) {
        return; // Don't update if invalid
      }
      // Block values less than or equal to 0
      const numValue = parseFloat(value);
      if (value !== '' && numValue <= 0) {
        return;
      }

      // Store the original value (with decimals)
      setOriginalQuantity(value);

      // If unit is EA, round to integer
      if (material.unit === 'EA' && value !== '') {
        const roundedValue = Math.round(parseFloat(value)).toString();
        setFormData(prev => ({
          ...prev,
          quantity: roundedValue
        }));
      } else {
        setFormData(prev => ({
          ...prev,
          quantity: value
        }));
      }
    } else {
      setFormData(prev => ({
        ...prev,
        [name]: value
      }));
    }

    // Clear error for this field
    setErrors(prev => ({
      ...prev,
      [name]: false
    }));

    // Check for insufficient stock when entryType is Debit or quantity changes
    if (name === 'entryType' && value === 'Debit') {
      const qty = parseFloat(formData.quantity) || 0;
      if (qty > balanceFor(formData.variantId)) {
        setShowInsufficientStockError(true);
      } else {
        setShowInsufficientStockError(false);
      }
    } else if (name === 'quantity' && formData.entryType === 'Debit') {
      const qty = parseFloat(value) || 0;
      if (qty > balanceFor(formData.variantId)) {
        setShowInsufficientStockError(true);
      } else {
        setShowInsufficientStockError(false);
      }
    } else if (name === 'entryType' && value !== 'Debit') {
      setShowInsufficientStockError(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    // Check if required fields are empty
    const variantMissing = variantInfo.hasVariants && !formData.variantId;
    if (!formData.quantity || !formData.entryType || variantMissing) {
      setShowRequiredError(true);
      setErrors({
        quantity: !formData.quantity,
        entryType: !formData.entryType,
        variantId: variantMissing
      });
      return;
    }

    // Validate material has required fields
    if (!material.materialCode || !material.materialName) {
      alert('Material data is incomplete. Missing required fields: materialCode or materialName.');
      console.error('Incomplete material data:', material);
      return;
    }

    setShowRequiredError(false);

    // Check for insufficient stock on Debit
    if (formData.entryType === 'Debit' && parseFloat(formData.quantity) > balanceFor(formData.variantId)) {
      setShowInsufficientStockError(true);
      return;
    }

    // Prepare entry data - ensure all required fields have values
    const entryData = {
      materialCode: material.materialCode,
      materialName: material.materialName,
      supplierCode: material.supplierCode || '',
      materialFlow: material.materialFlow || '',
      quantity: parseFloat(formData.quantity),
      unit: material.unit || 'EA',
      entryType: formData.entryType,
      ...(variantInfo.hasVariants ? { variantId: formData.variantId } : {})
    };

    setSubmitting(true);
    try {
      const token = sessionStorage.getItem('token');
      
      if (!token) {
        alert('Authentication token not found. Please log in again.');
        return;
      }

      const response = await fetch(`${import.meta.env.VITE_API_URL}/stock/entry`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(entryData)
      });

      const result = await response.json();

      if (response.ok) {
        setShowSuccessPopup(true);
        
        // Reset form after success
        setFormData({
          quantity: '',
          entryType: '',
          variantId: ''
        });
        setOriginalQuantity('');

        // Refresh current balance
        fetchCurrentBalance();
        fetchVariants();
        
        // Auto-hide popup after 2.5 seconds
        setTimeout(() => {
          setShowSuccessPopup(false);
        }, 2500);
      } else {
        console.error('Error response:', result);
        const errorMsg = result.message || 'Unknown error';
        const requiredFields = result.required ? `\nRequired fields: ${result.required.join(', ')}` : '';
        const errorDetails = result.error ? `\nDetails: ${result.error}` : '';
        alert(`Failed to create stock entry: ${errorMsg}${requiredFields}${errorDetails}`);
      }
    } catch (error) {
      console.error('Error creating stock entry:', error);
      alert('An error occurred while creating stock entry. Check console for details.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    navigate('/stock/entry');
  };

  if (!material) {
    return null;
  }

  return (
    <div className="es-wrapper">
      <Sidebar isExpanded={sidebarExpanded} onToggle={setSidebarExpanded} />
      <Navbar title="Stock Entry" onMenuClick={() => setSidebarExpanded(!sidebarExpanded)} />
      <div className="es-content page-with-navbar">
        <div className="es-container">
          <div className="es-main-panel">
            <form onSubmit={handleSubmit} className="es-form">
              <div className="es-form-section">
                <h3>Material Information (Read-Only)</h3>

                <div className="es-form-row">
                  <div className="es-form-group">
                    <label>Material Code</label>
                    <input
                      type="text"
                      value={material.materialCode || 'N/A'}
                      readOnly
                      className="es-readonly-input"
                    />
                  </div>

                  <div className="es-form-group">
                    <label>Material Name</label>
                    <input
                      type="text"
                      value={material.materialName || 'N/A'}
                      readOnly
                      className="es-readonly-input"
                    />
                  </div>
                </div>

                <div className="es-form-row">
                  <div className="es-form-group">
                    <label>Supplier Code</label>
                    <input
                      type="text"
                      value={material.supplierCode || 'N/A'}
                      readOnly
                      className="es-readonly-input"
                    />
                  </div>

                  <div className="es-form-group">
                    <label>Material Flow</label>
                    <input
                      type="text"
                      value={material.materialFlow || 'N/A'}
                      readOnly
                      className="es-readonly-input"
                    />
                  </div>
                </div>
              </div>

              <div className="es-form-section">
                <h3>Entry Details</h3>

                {variantInfo.hasVariants && (
                  <div className="es-form-row">
                    <div className="es-form-group">
                      <label htmlFor="variantId">BOM <span className="es-required">*</span></label>
                      <select
                        id="variantId"
                        value={formData.variantId}
                        className={`es-variant-select ${errors.variantId ? 'es-error-input' : ''}`}
                        onChange={(e) => handleVariantChange(e.target.value)}
                      >
                        <option value="">Select the BOM this stock belongs to</option>
                        {variantInfo.variants.map((item) => (
                          <option key={item.variantId} value={item.variantId}>
                            {item.label || item.variantId} (balance {Math.round((Number(item.balance) || 0) * 1000) / 1000} {material.unit || ''})
                          </option>
                        ))}
                      </select>
                      {variantInfo.unassigned > 0 && (
                        <span className="es-variant-note">
                          Unassigned stock: {Math.round(variantInfo.unassigned * 1000) / 1000} {material.unit || ''} (older entries not linked to a variant)
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="es-form-row">
                  <div className="es-form-group">
                    <label htmlFor="quantity">Quantity <span className="es-required">*</span></label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <input
                        type="text"
                        id="quantity"
                        name="quantity"
                        value={formData.quantity}
                        onChange={handleChange}
                        placeholder="Enter quantity"
                        required
                        className={`${errors.quantity ? 'es-error-input' : ''}`}
                        style={{ flex: 1 }}
                      />
                      <div style={{
                        padding: '12px 16px',
                        color: 'black',
                        fontWeight: '600',
                        fontSize: '14px',
                        minWidth: '60px',
                        textAlign: 'center',
                        whiteSpace: 'nowrap'
                      }}>
                        {material.unit || 'Units'}
                      </div>
                    </div>
                  </div>

                  <div className="es-form-group">
                    <label htmlFor="entryType">Entry Type <span className="es-required">*</span></label>
                    <Dropdown
                      title={formData.entryType ? `${formData.entryType} (${formData.entryType === 'Credit' ? 'Stock In' : 'Stock Out'})` : "Select entry type"}
                      onSelect={(value) => handleChange({ target: { name: 'entryType', value } })}
                      className={`rsuite-dropdown ${errors.entryType ? 'es-error-input' : ''}`}
                    >
                      <Dropdown.Item eventKey="Credit">Credit (Stock In)</Dropdown.Item>
                      <Dropdown.Item eventKey="Debit">Debit (Stock Out)</Dropdown.Item>
                    </Dropdown>
                  </div>
                </div>
              </div>

              <div className="es-form-actions">
                {showRequiredError && (
                  <div className="es-error-message">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"></circle>
                      <line x1="12" y1="8" x2="12" y2="12"></line>
                      <line x1="12" y1="16" x2="12.01" y2="16"></line>
                    </svg>
                    <span>Please fill in all required fields</span>
                  </div>
                )}
                {showInsufficientStockError && (
                  <div className="es-error-message" style={{ background: 'linear-gradient(135deg, #fee2e2, #fecaca)', color: '#991b1b' }}>
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"></circle>
                      <line x1="15" y1="9" x2="9" y2="15"></line>
                      <line x1="9" y1="9" x2="15" y2="15"></line>
                    </svg>
                    <span>Insufficient stock! Current balance{variantInfo.hasVariants ? ' of this variant' : ''}: {balanceFor(formData.variantId).toFixed(2)} {material.unit || 'units'}. Cannot debit {formData.quantity}.</span>
                  </div>
                )}
                <button type="button" className="es-cancel-btn" onClick={handleCancel}>
                  Cancel
                </button>
                <button type="submit" className="es-submit-btn" disabled={showInsufficientStockError || submitting}>
                  {submitting ? 'Saving...' : 'Create Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
      
      {showSuccessPopup && <StatusMessage message="Stock Entry Created" />}
    </div>
  );
};

export default EntryStock;
