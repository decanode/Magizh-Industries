// Falls back to /api so these screens also work on the local dev server, where VITE_API_URL is not set.
const API_URL = import.meta.env.VITE_API_URL || '/api';

const authHeaders = () => ({ Authorization: `Bearer ${sessionStorage.getItem('token')}` });

const toError = (data, status) => {
  const error = new Error((data && data.message) || `Request failed (${status})`);
  error.code = data?.code;
  error.details = data?.details;
  error.errors = Array.isArray(data?.errors) ? data.errors : [];
  error.status = status;
  return error;
};

// Calls the BOM API with the session token. Errors carry the server message, its code, details and error list.
export const bomApi = async (path = '', { method = 'GET', body } = {}) => {
  let response;
  try {
    response = await fetch(`${API_URL}/bom${path}`, {
      method,
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw toError(data, response.status);
  return data;
};

// Supplier price records (/api/supplier-prices). Same error handling as bomApi.
export const supplierPriceApi = async (path = '', { method = 'GET', body } = {}) => {
  let response;
  try {
    response = await fetch(`${API_URL}/supplier-prices${path}`, {
      method,
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw toError(data, response.status);
  return data;
};

// Generic call to any /api path with the session token (customer prices, relationships, price upload)
export const apiCall = async (path, { method = 'GET', body } = {}) => {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw toError(data, response.status);
  return data;
};
export const customerPriceApi = (path = '', options) => apiCall(`/customer-prices${path}`, options);

// Downloads a price upload template ('supplier' or 'customer')
export const downloadPriceTemplate = async (kind) => {
  let response;
  try {
    response = await fetch(`${API_URL}/price-upload/${kind}/template`, { headers: authHeaders() });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  if (!response.ok) throw toError(await response.json().catch(() => ({})), response.status);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `${kind}-prices-template.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

// The material master: ECs are materialFlow FIN, raw materials are materialFlow BOM.
export const fetchMasterMaterials = async () => {
  let response;
  try {
    response = await fetch(`${API_URL}/master`, { headers: authHeaders() });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw toError(data, response.status);
  return (data.masters || []).filter((item) => item && item.status !== 'archived' && item.status !== 'deleted');
};

// Downloads the Excel template with the token (a plain link cannot send the Authorization header)
export const downloadTemplate = async () => {
  let response;
  try {
    response = await fetch(`${API_URL}/bom/upload/template`, { headers: authHeaders() });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw toError(data, response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'bom-template.xlsx';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

// Rounds to at most 3 decimals for display
export const fmt = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return String(Math.round(number * 1000) / 1000);
};

export const formatDateTime = (value) => {
  if (!value) return '-';
  const date = new Date(typeof value === 'object' && value._seconds ? value._seconds * 1000 : value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

// usedBy may be a list of codes or of { sycdCode } objects
export const usedByCodes = (usedBy) =>
  (Array.isArray(usedBy) ? usedBy : []).map((entry) => (typeof entry === 'string' ? entry : entry?.sycdCode)).filter(Boolean);

// Accepts only a positive number with up to 3 decimals while typing
export const isQtyInput = (text) => /^\d*\.?\d{0,3}$/.test(text);
