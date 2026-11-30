// Lending (returnable delivery note) API helper (/api/lending)
export { formatMoney, formatDate, openPdf } from '../Sales/salesApi';
export { newKey } from '../Purchase/purchaseApi';

const API_URL = import.meta.env.VITE_API_URL || '/api';

export const lendingApi = async (path = '', { method = 'GET', body, key } = {}) => {
  const token = sessionStorage.getItem('token');
  let response;
  try {
    response = await fetch(`${API_URL}/lending${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(key ? { 'x-idempotency-key': key } : {}) },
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

export const describeLendingError = (error) => {
  if (Array.isArray(error.details) && error.details.length) {
    const lines = error.details.map((d) => {
      if (d.available !== undefined) return `${d.materialName}: ${d.requested} asked, only ${d.available} in stock`;
      if (d.remaining !== undefined) return `${d.materialName}: ${d.requested} entered, only ${d.remaining} outstanding`;
      return JSON.stringify(d);
    });
    return `${error.message} - ${lines.join('; ')}`;
  }
  return error.message;
};

export const noteState = (note) => {
  if (note.status === 'Cancelled') return { label: 'Cancelled', tone: 'inactive' };
  if (note.status === 'Closed') return { label: 'Closed', tone: 'active' };
  if (note.overdue) return { label: `Overdue ${note.daysOverdue}d`, tone: 'overdue' };
  return { label: note.status, tone: 'pending' };
};
