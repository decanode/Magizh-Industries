const { db } = require('../config/firebase');

// Extra holidays beyond Sundays. One document per date (the date is the document id), so a date can't be listed twice.
class HolidayService {
  constructor() {
    this.collection = db.collection('holidays');
  }

  // Holidays whose date starts with the given prefix: "2026" for a year, "2026-10" for a month.
  async listByPrefix(prefix) {
    const snapshot = await this.collection.where('date', '>=', prefix).where('date', '<=', `${prefix}\uf8ff`).get();
    return snapshot.docs.map((doc) => doc.data()).sort((a, b) => a.date.localeCompare(b.date));
  }

  async add(date, name, actorId) {
    const holiday = { date, name: String(name).trim(), createdAt: new Date().toISOString(), createdBy: actorId };
    await this.collection.doc(date).set(holiday);
    return holiday;
  }

  async remove(date) {
    await this.collection.doc(date).delete();
  }
}

module.exports = HolidayService;
