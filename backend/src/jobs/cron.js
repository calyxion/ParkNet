const cron = require('node-cron');
const Booking = require('../models/Booking');
const SlotHold = require('../models/SlotHold');

cron.schedule('* * * * *', async () => {
  try {
    const currentTime = new Date();
    const fifteenMinsAgo = new Date(currentTime.getTime() - 15 * 60000);

    const expiredBookings = await Booking.find({ status: 'PENDING', createdAt: { $lt: fifteenMinsAgo } }).select('_id parkingId slotId').lean();
    if (expiredBookings.length > 0) {
      await Booking.updateMany(
        { _id: { $in: expiredBookings.map(b => b._id) } },
        { $set: { status: 'CANCELLED', cancellationReason: 'Payment timeout' } }
      );
      if (global.io) {
        expiredBookings.forEach(b => {
          const pid = String(b.parkingId);
          global.io.to(pid).emit('booking_updated', { _id: b._id, status: 'CANCELLED' });
          global.io.to('DEFAULT_PARKING_ID').emit('booking_updated', { _id: b._id, status: 'CANCELLED' });
          global.io.to(pid).emit('slot_updated', { _id: b.slotId });
          global.io.to('DEFAULT_PARKING_ID').emit('slot_updated', { _id: b.slotId });
        });
      }
    }

    const expiredHolds = await SlotHold.find({ expiresAt: { $lte: currentTime } }).select('_id slotId parkingId').lean();
    if (expiredHolds.length > 0) {
      await SlotHold.deleteMany({ _id: { $in: expiredHolds.map(h => h._id) } });
      if (global.io) {
        expiredHolds.forEach(h => {
          const pid = String(h.parkingId);
          global.io.to(pid).emit('slot:released', { slotId: h.slotId });
          global.io.to('DEFAULT_PARKING_ID').emit('slot:released', { slotId: h.slotId });
        });
      }
    }
  } catch (error) {
    console.error('Error running cron job:', error);
  }
});

module.exports = () => {
  console.log('Cron jobs initialized');
};
