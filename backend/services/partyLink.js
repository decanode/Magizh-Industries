const { db } = require('../config/firebase');

// Links a record to the customer or supplier master. The screen sends the master record's id; the server looks it up,
// so the number and name stored always come from the master (never from the screen).
// Returns { id, code, name } or null when `id` is empty. Throws an error with code 'VALIDATION' when it is not found.
const resolveParty = async (collectionName, id, label) => {
  const value = String(id ?? '').trim();
  if (!value) return null;
  const snapshot = await db.collection(collectionName).doc(value).get();
  if (!snapshot.exists) {
    const error = new Error(`${label} not found in the ${label} master (it may be archived)`);
    error.code = 'VALIDATION';
    throw error;
  }
  const data = snapshot.data();
  return { id: snapshot.id, code: String(data.code || ''), name: String(data.name || '') };
};

const resolveSupplier = (id) => resolveParty('suppliers', id, 'Supplier');
const resolveCustomer = (id) => resolveParty('customers', id, 'Customer');

module.exports = { resolveSupplier, resolveCustomer };
