// Purchase flow API helper (/api/purchase). Errors carry the server message, code and details.
export { formatMoney, formatDate, openPdf } from '../Sales/salesApi';

const API_URL = import.meta.env.VITE_API_URL || '/api';

export const purchaseApi = async (path = '', { method = 'GET', body, key } = {}) => {
  const token = sessionStorage.getItem('token');
  let response;
  try {
    response = await fetch(`${API_URL}/purchase${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(key ? { 'x-idempotency-key': key } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `Request failed (${response.status})`);
    error.code = data.code;
    error.details = data.details;
    throw error;
  }
  return data;
};

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

// The stages of a purchase order, in order
export const STAGES = ['Open', 'In Receipt', 'Received', 'Invoiced', 'Complete'];

export const statusTone = (status) => {
  if (status === 'Cancelled') return 'inactive';
  if (status === 'Complete' || status === 'Accounted' || status === 'Posted') return 'active';
  return 'pending';
};

// Plain-language text for errors that carry details (over-receipt, stock already used)
export const describeError = (error) => {
  if (Array.isArray(error.details) && error.details.length) {
    const lines = error.details.map((d) => {
      if (d.remaining !== undefined) return `${d.materialName}: ${d.requested} entered, only ${d.remaining} open`;
      if (d.inStock !== undefined) return `${d.materialName}: ${d.received} received, only ${d.inStock} left in stock`;
      return JSON.stringify(d);
    });
    return `${error.message} - ${lines.join('; ')}`;
  }
  return error.message;
};
