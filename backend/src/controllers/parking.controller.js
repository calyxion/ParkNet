const Parking = require('../models/Parking');
const ParkingSlot = require('../models/ParkingSlot');

// @desc    Create parking facility
// @route   POST /api/parking
// @access  Owner
exports.createParking = async (req, res) => {
  try {
    req.body.ownerId = req.user.id;

    const parking = await Parking.create(req.body);

    res.status(201).json({
      success: true,
      message: 'Parking facility created',
      data: parking
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all parking facilities
// @route   GET /api/parking
// @access  Public
exports.getParkings = async (req, res) => {
  try {
    let query = { status: 'APPROVED' };
    
    if (req.query.ev_only === 'true') {
      const evSlots = await ParkingSlot.find({ slotType: 'EV' }).select('parkingId');
      const parkingIdsWithEV = evSlots.map(slot => slot.parkingId);
      query._id = { $in: parkingIdsWithEV };
    }

    const parkings = await Parking.find(query);

    res.status(200).json({
      success: true,
      data: parkings
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a parking slot
// @route   POST /api/parking/:parkingId/slots
// @access  Owner
exports.createSlot = async (req, res) => {
  try {
    const parking = await Parking.findById(req.params.parkingId);

    if (!parking) {
      return res.status(404).json({ success: false, message: 'Parking not found' });
    }

    // Make sure user is parking owner
    if (parking.ownerId.toString() !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(401).json({ success: false, message: 'Not authorized to add a slot to this parking' });
    }

    req.body.parkingId = req.params.parkingId;

    const slot = await ParkingSlot.create(req.body);

    res.status(201).json({
      success: true,
      message: 'Parking slot created',
      data: slot
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get parking slots
// @route   GET /api/parking/:parkingId/slots
// @access  Public
exports.getSlots = async (req, res) => {
  try {
    let parkingId = req.params.parkingId;
    
    // If frontend sends the placeholder, fallback to the first parking in the DB
    if (parkingId === 'DEFAULT_PARKING_ID') {
      const defaultParking = await Parking.findOne();
      if (defaultParking) {
        parkingId = defaultParking._id;
      }
    }

    const facility = parkingId ? await Parking.findById(parkingId).select('ownerId').lean() : null;
    const staff = req.user?.role === 'ADMIN' || (
      req.user?.role === 'OWNER' && facility && String(facility.ownerId) === String(req.user.id)
    );
    const SlotHold = require('../models/SlotHold');
    const Booking = require('../models/Booking');
    const [rawSlots, holds] = await Promise.all([
      ParkingSlot.find({ parkingId }).lean(),
      SlotHold.find({ parkingId, expiresAt: { $gt: new Date() } }).select('slotId userId expiresAt').lean()
    ]);
    const holdMap = new Map(holds.map(h => [String(h.slotId), { userId: String(h.userId), expiresAt: h.expiresAt }]));
    const activeBookingIds = rawSlots.map(s => s.currentBookingId).filter(Boolean);
    const activeBookings = activeBookingIds.length
      ? await Booking.find({ _id: { $in: activeBookingIds } }).select('_id bookingNumber').lean()
      : [];
    const bookingCodeMap = new Map(activeBookings.map(b => [String(b._id), b.bookingNumber]));

    let slots = rawSlots.map(s => {
      const hold = holdMap.get(String(s._id));
      const bNum = s.currentBookingId ? bookingCodeMap.get(String(s.currentBookingId)) : undefined;
      return {
        ...s,
        ...(bNum ? { currentBookingNumber: bNum } : {}),
        ...(hold ? { held: true, heldUntil: hold.expiresAt } : {})
      };
    });
    if (!staff) {
      const mine = new Set((req.user ? await Booking.find({ userId: req.user._id }).distinct('_id') : []).map(String));
      slots = slots.map(({ currentVehiclePlate, currentVehicleType, currentOwnerName, currentBookingId, currentBookingNumber, ...rest }) =>
        mine.has(String(currentBookingId)) ? { ...rest, currentVehiclePlate, currentVehicleType, currentOwnerName, currentBookingId, currentBookingNumber } : rest);
    }

    res.status(200).json({
      success: true,
      parkingId: parkingId ? String(parkingId) : null,
      data: slots
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
