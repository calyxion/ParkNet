const Booking = require('../models/Booking');
const ParkingSlot = require('../models/ParkingSlot');
const { checkAvailability } = require('../services/availability.service');
const { calculateDynamicPrice } = require('../services/pricing.service');
const crypto = require('crypto');

// @desc    Check availability
// @route   GET /api/bookings/availability
// @access  Public
exports.getAvailability = async (req, res) => {
  try {
    const { parkingId, date, startTime, endTime } = req.query;

    if (!parkingId || !date || !startTime || !endTime) {
      return res.status(400).json({ success: false, message: 'Please provide parkingId, date, startTime, and endTime' });
    }

    const availableSlots = await checkAvailability(parkingId, date, startTime, endTime);

    res.status(200).json({
      success: true,
      data: availableSlots
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create booking
// @route   POST /api/bookings
// @access  Commuter
const SlotLock = require('../models/SlotLock');

// Live payments apply when Razorpay is configured and this is not a demo
const paymentsLive = () => !!process.env.RAZORPAY_KEY_SECRET && process.env.DEMO_MODE !== 'true';

async function checkPayment({ razorpay_order_id: order, razorpay_payment_id: id, razorpay_signature: sig }, total) {
  if (!order || !id || !sig) return false;
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${order}|${id}`).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  if (await Booking.exists({ paymentId: id })) return false; // one payment, one booking
  const Razorpay = require('razorpay');
  const paid = await new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }).orders.fetch(order);
  return paid.amount >= Math.round(total * 100);
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

exports.createBooking = async (req, res) => {
  const lockKey = String(req.body.slotId);
  let locked = false;
  try {
    try {
      await SlotLock.create({ _id: lockKey });
      locked = true;
    } catch (e) {
      if (e.code === 11000) return res.status(409).json({ success: false, message: 'Slot is being booked, try again' });
      throw e;
    }
    let { parkingId, slotId, date, startTime, endTime, amount, vehiclePlate, vehicleType, guestName } = req.body;
    const savedVehicleType = vehicleType || 'Car';

    if (!HHMM.test(startTime) || !HHMM.test(endTime) || startTime === endTime) {
      return res.status(400).json({ success: false, message: 'Invalid booking time' });
    }

    // 1. Fetch slot base price and override parkingId
    const slot = await ParkingSlot.findById(slotId);
    if (!slot) return res.status(404).json({ success: false, message: 'Slot not found' });

    // Enforce EV-only rule on EV charging slots
    if (String(slot.slotType || '').toUpperCase() === 'EV' && savedVehicleType !== 'EV Car') {
      return res.status(400).json({ success: false, message: 'Only EV Cars are allowed in EV charging slots' });
    }
    
    // Override parkingId with the actual parkingId of the slot
    parkingId = slot.parkingId.toString();

    // 2. Check availability
    const availableSlots = await checkAvailability(parkingId, date, startTime, endTime, req.user.id);
    const isAvailable = availableSlots.some(s => s._id.toString() === slotId);
    if (!isAvailable) {
      return res.status(400).json({ success: false, message: 'Slot is not available for the requested time' });
    }
    
    // 3. Calculate dynamic price from real facility occupancy
    const [totalFacilitySlots, occupiedFacilitySlots] = await Promise.all([
      ParkingSlot.countDocuments({ parkingId }),
      ParkingSlot.countDocuments({ parkingId, status: 'OCCUPIED' })
    ]);
    const occupancyPct = totalFacilitySlots > 0 ? Math.round((occupiedFacilitySlots / totalFacilitySlots) * 100) : 0;
    const pricingObj = await calculateDynamicPrice(parkingId, slot.pricePerHour, startTime, endTime, occupancyPct);
    
    // 4. Override amount with calculated amount (bypass validation for now)
    amount = pricingObj.total;

    let paymentId;
    if (paymentsLive() && req.user.role === 'COMMUTER') {
      if (!(await checkPayment(req.body, amount))) return res.status(402).json({ success: false, message: 'Payment could not be verified' });
      paymentId = req.body.razorpay_payment_id;
    }

    const bookingNumber = 'BKG' + Date.now().toString().slice(-6) + crypto.randomBytes(2).toString('hex').toUpperCase();
    const qrTokenId = crypto.randomBytes(16).toString('hex');

    const booking = await Booking.create({
      bookingNumber,
      userId: req.user.id,
      parkingId,
      slotId,
      date,
      startTime,
      endTime,
      amount,
      vehiclePlate,
      vehicleType: savedVehicleType,
      ownerName: guestName,
      qrTokenId,
      paymentId,
      status: 'CONFIRMED'
    });

    // Update the slot status to OCCUPIED
    slot.status = 'OCCUPIED';
    slot.currentVehiclePlate = vehiclePlate;
    slot.currentVehicleType = savedVehicleType;
    slot.currentOwnerName = guestName;
    slot.occupiedSince = new Date();
    slot.currentBookingId = booking._id;
    await slot.save();

    // Clear any hold on this slot once booked
    await require('../models/SlotHold').deleteMany({ slotId }).catch(() => {});

    // Emit real-time event to everyone viewing this parking facility
    if (global.io) {
      const payload = { _id: slot?._id, status: slot?.status, bookingId: booking._id };
      global.io.to(parkingId).emit('slot_updated', payload);
      global.io.to('DEFAULT_PARKING_ID').emit('slot_updated', payload);
      global.io.to(parkingId).emit('booking_updated', { _id: booking._id, status: booking.status });
      global.io.to('DEFAULT_PARKING_ID').emit('booking_updated', { _id: booking._id, status: booking.status });
    }

    res.status(201).json({
      success: true,
      message: 'Booking created',
      data: booking
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  } finally {
    if (locked) await SlotLock.deleteOne({ _id: lockKey }).catch(() => {});
  }
};

exports.cancelBooking = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const facility = await require('../models/Parking').findById(booking.parkingId).select('ownerId').lean();
    const canCancel = req.user.role === 'ADMIN'
      || booking.userId.toString() === req.user.id
      || (req.user.role === 'OWNER' && facility?.ownerId?.toString() === req.user.id);
    if (!canCancel) return res.status(403).json({ success: false, message: 'Not authorized' });

    if (!['PENDING', 'CONFIRMED'].includes(booking.status)) {
      return res.status(400).json({ success: false, message: 'Only pending or confirmed bookings can be cancelled.' });
    }

    const fee = booking.amount * 0.25;
    const refund = booking.amount * 0.75;

    booking.originalAmount = booking.amount;
    booking.cancellationFee = fee;
    booking.refundAmount = refund;
    booking.refundStatus = 'PENDING';
    booking.status = 'CANCELLED';
    
    await booking.save();

    // Trigger waitlist notification if anyone is waiting
    const Waitlist = require('../models/Waitlist');
    const waitlistEntry = await Waitlist.findOne({ parkingId: booking.parkingId, status: 'WAITING' }).sort('createdAt');
    if (waitlistEntry) {
      waitlistEntry.status = 'NOTIFIED';
      waitlistEntry.notifiedAt = new Date();
      waitlistEntry.expiresAt = new Date(Date.now() + 10 * 60000); // 10 minutes
      await waitlistEntry.save();
      
      if (global.io) {
        global.io.to(waitlistEntry.userId.toString()).emit('waitlist:updated', { message: 'Slot available', parkingId: booking.parkingId });
      }
    }

    // Release the slot if it is currently assigned to this booking
    const slot = await ParkingSlot.findById(booking.slotId);
    if (slot && String(slot.currentBookingId) === String(booking._id)) {
      slot.status = 'AVAILABLE';
      slot.currentVehiclePlate = null;
      slot.currentVehicleType = null;
      slot.currentOwnerName = null;
      slot.occupiedSince = null;
      slot.currentBookingId = null;
      await slot.save();
    }

    if (global.io) {
      const pid = booking.parkingId.toString();
      global.io.to(pid).emit('booking:cancelled', { slotId: booking.slotId, bookingId: booking._id });
      global.io.to('DEFAULT_PARKING_ID').emit('booking:cancelled', { slotId: booking.slotId, bookingId: booking._id });
      global.io.to(pid).emit('slot_updated', { _id: booking.slotId, status: slot?.status || 'AVAILABLE' });
      global.io.to('DEFAULT_PARKING_ID').emit('slot_updated', { _id: booking.slotId, status: slot?.status || 'AVAILABLE' });
      global.io.to(pid).emit('booking_updated', { _id: booking._id, status: booking.status });
      global.io.to('DEFAULT_PARKING_ID').emit('booking_updated', { _id: booking._id, status: booking.status });
    }

    res.status(200).json({
      success: true,
      message: 'Booking cancelled. 25% fee applied.',
      refundAmount: refund
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.completeBooking = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    
    const facility = await require('../models/Parking').findById(booking.parkingId);
    const allowed = req.user.role === 'ADMIN' || booking.userId.toString() === req.user.id || facility?.ownerId.toString() === req.user.id;
    if (!allowed) return res.status(403).json({ success: false, message: 'Not authorized' });
    if (!['PENDING', 'CONFIRMED', 'ACTIVE'].includes(booking.status)) {
      return res.status(400).json({ success: false, message: 'Booking is already closed' });
    }

    // Normal checkout implies the booking was active/pending
    booking.status = 'COMPLETED';
    booking.paymentId = req.body.paymentId || 'CASH_PAYMENT';
    await booking.save();
    
    // Release the slot
    const slot = await ParkingSlot.findById(booking.slotId);
    if (slot) {
      slot.status = 'AVAILABLE';
      slot.currentVehiclePlate = null;
      slot.currentVehicleType = null;
      slot.currentOwnerName = null;
      slot.occupiedSince = null;
      slot.currentBookingId = null;
      await slot.save();
    }
    
    if (global.io) {
      const pid = booking.parkingId.toString();
      global.io.to(pid).emit('slot_updated', { _id: slot?._id, status: slot?.status });
      global.io.to('DEFAULT_PARKING_ID').emit('slot_updated', { _id: slot?._id, status: slot?.status });
      global.io.to(pid).emit('booking_updated', { _id: booking._id, status: booking.status });
      global.io.to('DEFAULT_PARKING_ID').emit('booking_updated', { _id: booking._id, status: booking.status });
    }

    res.status(200).json({
      success: true,
      message: 'Booking completed successfully.',
      data: booking
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.getUserBookings = async (req, res) => {
  try {
    let filter = {};
    if (req.user.role === 'COMMUTER') {
      filter.userId = req.user.id;
    } else if (req.user.role === 'OWNER') {
      const own = await require('../models/Parking').find({ ownerId: req.user.id }).distinct('_id');
      filter.$or = [{ parkingId: { $in: own } }, { userId: req.user.id }];
    }
    const bookings = await Booking.find(filter)
      .populate('slotId')
      .populate('userId', 'name email')
      .sort({ createdAt: -1 })
      .limit(50);
    res.status(200).json({ success: true, data: bookings });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
