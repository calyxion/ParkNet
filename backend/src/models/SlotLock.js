const mongoose = require('mongoose');

// _id is the slot id, so only one request at a time can hold a slot
module.exports = mongoose.model('SlotLock', new mongoose.Schema({
  _id: String,
  createdAt: { type: Date, default: Date.now, expires: 30 }
}));
