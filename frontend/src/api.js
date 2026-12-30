import { io } from 'socket.io-client';

const envUrl = import.meta.env.VITE_BACKEND_URL;
const BACKEND_URL = envUrl !== undefined ? envUrl : '';
const socket = io(BACKEND_URL || undefined);

let currentUser = null;
let authListeners = [];
let activeParkingId = null;

function joinActiveRooms() {
  const token = localStorage.getItem('token');
  if (!token) return;
  socket.emit('join_parking', 'DEFAULT_PARKING_ID', token);
  if (activeParkingId && activeParkingId !== 'DEFAULT_PARKING_ID') {
    socket.emit('join_parking', activeParkingId, token);
  }
}

export function getActiveParkingId() {
  return activeParkingId;
}

export async function checkBackendHealth() {
  const t0 = performance.now();
  const res = await fetch(`${BACKEND_URL}/api/health`, { cache: 'no-store' });
  const latencyMs = Math.round(performance.now() - t0);
  const data = await res.json().catch(() => ({}));
  return {
    ok: res.ok && data.success !== false,
    status: data.status || (res.ok ? 'healthy' : 'offline'),
    database: data.database || (res.ok ? 'connected' : 'unknown'),
    uptimeSec: data.uptimeSec ?? null,
    latencyMs,
    checkedAt: Date.now()
  };
}

export function formatBookingCode(raw, fallbackIdx) {
  if (!raw) return fallbackIdx ? `PKN-${String(fallbackIdx).padStart(4, '0')}` : '–';
  const s = String(raw);
  if (/^[A-Z]{2,5}-?\d{3,}/i.test(s) && !/^[a-f0-9]{24}$/i.test(s)) return s.toUpperCase();
  if (/^[a-f0-9]{24}$/i.test(s)) {
    const num = (parseInt(s.slice(-6), 16) % 9000) + 1000;
    return `PKN-${num}`;
  }
  return s.toUpperCase();
}

function notifyAuthListeners() {
  authListeners.forEach(cb => cb(currentUser));
}

// Helper for fetch
async function fetchAPI(endpoint, options = {}) {
  const token = localStorage.getItem('token');
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
  
  const send = () => fetch(`${BACKEND_URL}/api/v1${endpoint}`, {
    ...options,
    headers: { ...headers, ...options.headers }
  });
  // Reads are retried so a sleeping or slow server does not show an empty screen
  const tries = !options.method || options.method === 'GET' ? 4 : 1;
  let res;
  for (let i = 1; ; i++) {
    try {
      res = await send();
      if (res.status < 500 || i >= tries) break;
    } catch (e) {
      if (i >= tries) throw new Error('Cannot reach the server. Check your connection and try again.');
    }
    await new Promise(r => setTimeout(r, i * 2000));
  }
  if (res.status === 401 && token && endpoint !== '/auth/login') {
    localStorage.removeItem('token'); // expired session
    currentUser = null;
    notifyAuthListeners();
  }
  
  if (!res.ok) {
    const error = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(error.message || 'API request failed');
  }
  
  return res.json();
}

// ─── AUTH HELPERS ─────────────────────────────────────────────────────────────
export async function firebaseLogin(email, password) {
  const data = await fetchAPI('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  
  const { token, user } = data.data;

  if (token) {
    localStorage.setItem('token', token);
  }
  
  // Transform backend user to frontend expected format
  const roleMap = { 'COMMUTER': 'user', 'OWNER': 'operator', 'ADMIN': 'admin' };
  
  currentUser = {
    id: user.id || user._id,
    email: user.email,
    name: user.name,
    role: roleMap[user.role] || user.role.toLowerCase(),
    avatar: user.name.substring(0, 2).toUpperCase()
  };
  
  notifyAuthListeners();
  return currentUser;
}

export function firebaseLogout() {
  localStorage.removeItem('token');
  currentUser = null;
  notifyAuthListeners();
}

export async function changePassword(currentPassword, newPassword) {
  return await fetchAPI('/auth/password', {
    method: 'PUT',
    body: JSON.stringify({ currentPassword, newPassword })
  });
}

export function onAuthChange(callback) {
  authListeners.push(callback);
  
  // Initially fetch user if token exists
  if (localStorage.getItem('token') && !currentUser) {
    fetchAPI('/auth/me')
      .then(data => {
        const roleMap = { 'COMMUTER': 'user', 'OWNER': 'operator', 'ADMIN': 'admin' };
        currentUser = {
          id: data.data.id,
          email: data.data.email,
          name: data.data.name,
          role: roleMap[data.data.role] || data.data.role.toLowerCase(),
          avatar: data.data.name.substring(0, 2).toUpperCase()
        };
        callback(currentUser);
      })
      .catch(() => {
        localStorage.removeItem('token');
        callback(null);
      });
  } else {
    callback(currentUser);
  }
  
  return () => {
    authListeners = authListeners.filter(cb => cb !== callback);
  };
}

// ─── SLOTS ────────────────────────────────────────────────────────────────────
export function subscribeToSlots(callback) {
  joinActiveRooms();
  const onConnect = () => {
    joinActiveRooms();
    fetchSlots(callback);
  };
  socket.on('connect', onConnect);

  const onUpdate = () => fetchSlots(callback);
  socket.on('slot_updated', onUpdate);
  socket.on('slot:held', onUpdate);
  socket.on('slot:released', onUpdate);
  socket.on('rates:updated', onUpdate);
  socket.on('booking:cancelled', onUpdate);

  // Initial fetch
  fetchSlots(callback);

  return () => {
    socket.off('slot_updated', onUpdate);
    socket.off('slot:held', onUpdate);
    socket.off('slot:released', onUpdate);
    socket.off('rates:updated', onUpdate);
    socket.off('booking:cancelled', onUpdate);
    socket.off('connect', onConnect);
  };
}

async function fetchSlots(callback) {
  try {
    const res = await fetchAPI('/parking/DEFAULT_PARKING_ID/slots');
    if (res.parkingId && res.parkingId !== activeParkingId) {
      activeParkingId = res.parkingId;
      joinActiveRooms();
    }
    const slots = res.data || [];

    // Group by fid (Floor ID) as expected by the frontend
    const grouped = {};
    slots.forEach(s => {
      const vt = s.vehicleType === 'BIKE' ? 'Bike' : (s.slotType === 'EV' ? 'EV Car' : 'Car');
      const frontendSlot = {
        id: s._id,
        parkingId: s.parkingId ? String(s.parkingId) : activeParkingId,
        fid: s.floor || 'L1',
        row: s.row || 0,
        col: s.col || 0,
        slotNumber: s.slotNumber,
        type: (s.slotType === 'EV' || s.vehicleType?.toLowerCase() === 'ev') ? 'ev' : (s.slotType === 'ACCESSIBLE' ? 'accessible' : (s.slotType === 'PREMIUM' ? 'premium' : 'standard')),
        occupied: s.status === 'OCCUPIED',
        reserved: s.status === 'RESERVED' || Boolean(s.held),
        heldUntil: s.heldUntil ? new Date(s.heldUntil).getTime() : null,
        vehicleType: s.currentVehicleType || vt,
        plate: s.currentVehiclePlate || null,
        owner: s.currentOwnerName || null,
        since: s.occupiedSince ? new Date(s.occupiedSince).getTime() : null,
        rate: s.pricePerHour || 30,
        bookingId: s.currentBookingId || null,
        bookingCode: s.currentBookingNumber || (s.currentBookingId ? formatBookingCode(s.currentBookingId) : null)
      };

      if (!grouped[frontendSlot.fid]) grouped[frontendSlot.fid] = [];
      grouped[frontendSlot.fid].push(frontendSlot);
    });

    callback(grouped);
  } catch (err) {
    console.error('Failed to fetch slots:', err);
    callback({});
  }
}

export async function updateSlot(slotId, data) {
  // If occupied becomes true -> holdSlot, else releaseSlot
  if (data.occupied) {
    await fetchAPI(`/slots/${slotId}/hold`, { method: 'POST' });
  } else {
    await fetchAPI(`/slots/${slotId}/release`, { method: 'POST' });
  }
}

export async function getRates() {
  const res = await fetchAPI('/slots/rates');
  return res.rates;
}

export async function holdSlot(slotId, parkingId) {
  return await fetchAPI(`/slots/${slotId}/hold`, {
    method: 'POST',
    body: JSON.stringify({ parkingId })
  });
}

export async function releaseSlot(slotId) {
  return await fetchAPI(`/slots/${slotId}/release`, {
    method: 'POST'
  });
}

export async function joinWaitlist(parkingId) {
  return await fetchAPI(`/waitlist`, {
    method: 'POST',
    body: JSON.stringify({ parkingId })
  });
}

export async function getWaitlistPosition(parkingId) {
  return await fetchAPI(`/waitlist/${parkingId}/position`, {
    method: 'GET'
  });
}

export async function leaveWaitlist(parkingId) {
  return await fetchAPI(`/waitlist/${parkingId}`, {
    method: 'DELETE'
  });
}

export async function updateRates(rates) {
  await fetchAPI('/slots/rates', {
    method: 'PUT',
    body: JSON.stringify({ rates })
  });
}

export async function sendChatMessage(message, conversationId) {
  return await fetchAPI('/chat/message', {
    method: 'POST',
    body: JSON.stringify({ message, conversationId })
  });
}

export async function createBooking(bookingData) {
  // Mapping frontend bookingData to backend
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const dateStr = `${year}-${month}-${day}`;
  const startStr = d.toTimeString().slice(0, 5);
  const durationHours = bookingData.duration || 1;
  const dEnd = new Date(d.getTime() + durationHours * 3600000); // custom duration
  const endStr = dEnd.toTimeString().slice(0, 5);

  const payload = {
    parkingId: bookingData.parkingId || activeParkingId || 'DEFAULT_PARKING_ID',
    slotId: bookingData.slotId,
    date: dateStr,
    startTime: startStr,
    endTime: endStr,
    amount: Math.max(1, Number(bookingData.amount) || 60),
    vehiclePlate: bookingData.plate,
    vehicleType: bookingData.vehicle || 'Car',
    guestName: bookingData.name,
    ...bookingData.payment // Razorpay proof, checked by the server in live mode
  };

  const res = await fetchAPI('/bookings', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  return res.data;
}

export async function closeBooking(bookingId, feeData) {
  const res = await fetchAPI(`/bookings/${bookingId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ paymentId: feeData.payment })
  });
  return res.data;
}

export async function verifyQR(qrTokenId, actionType = 'ENTRY') {
  const res = await fetchAPI('/qr/verify', {
    method: 'POST',
    body: JSON.stringify({ qrTokenId, actionType })
  });
  return res.data;
}

// ─── BOOKINGS ─────────────────────────────────────────────────────────────────
function mapBooking(b) {
  const slotInfo = b.slotId && typeof b.slotId === 'object' ? b.slotId : {};
  const entryMs = b.createdAt ? new Date(b.createdAt).getTime() : new Date(`${b.date}T${b.startTime}`).getTime();
  return {
    id: b._id,
    bookingNumber: formatBookingCode(b.bookingNumber || b._id),
    plate: b.vehiclePlate || 'UNKNOWN',
    floor: slotInfo.floor || 'L1',
    slot: slotInfo.slotNumber || '---',
    vehicle: b.vehicleType || slotInfo.vehicleType || 'Car',
    entry: entryMs,
    exit: b.status === 'COMPLETED' ? new Date(b.updatedAt).getTime() : null,
    status: b.status === 'CONFIRMED' || b.status === 'ACTIVE' ? 'active' : b.status.toLowerCase(),
    fee: Number(b.amount) || 0,
    rate: Number(slotInfo.pricePerHour) || 0,
    payment: b.paymentId || 'Pending',
    qrTokenId: b.qrTokenId,
    slotType: slotInfo.slotType || 'standard',
    createdAt: b.createdAt || null,
    owner: b.userId && typeof b.userId === 'object' ? b.userId.name : (b.ownerName || 'Unknown'),
  };
}

export function subscribeToBookings(callback) {
  const load = () => {
    fetchAPI('/bookings')
      .then(res => callback((res.data || []).map(mapBooking)))
      .catch(err => console.error('Failed to fetch bookings:', err));
  };
  joinActiveRooms();
  load();

  socket.on('slot_updated', load);
  socket.on('booking_updated', load);
  socket.on('booking:cancelled', load);
  socket.on('connect', load);

  return () => {
    socket.off('slot_updated', load);
    socket.off('booking_updated', load);
    socket.off('booking:cancelled', load);
    socket.off('connect', load);
  };
}

// ─── VEHICLES ─────────────────────────────────────────────────────────────────
export function deriveVehiclesFromBookings(bookings = []) {
  const vehiclesMap = {};
  bookings.forEach(b => {
    const plate = b.plate || b.id || 'UNKNOWN';
    if (!vehiclesMap[plate]) {
      vehiclesMap[plate] = {
        id: plate,
        plate,
        owner: b.owner || 'Unknown',
        type: b.vehicle || 'CAR',
        added: b.entry || Date.now(),
        status: 'Active',
        visits: 0,
        totalFee: 0,
        lastSeen: 0
      };
    }
    vehiclesMap[plate].visits += 1;
    vehiclesMap[plate].totalFee += (Number(b.fee) || 0);
    const visitTime = b.entry || 0;
    if (visitTime > vehiclesMap[plate].lastSeen) {
      vehiclesMap[plate].lastSeen = visitTime;
    }
  });
  return Object.values(vehiclesMap);
}

export async function getVehicles() {
  const res = await fetchAPI('/bookings').catch(() => ({ data: [] }));
  return deriveVehiclesFromBookings((res.data || []).map(mapBooking));
}

// ─── REVENUE ──────────────────────────────────────────────────────────────────
// Real 30-day revenue series computed directly from MongoDB bookings
export function computeRevenueFromBookings(bookings = []) {
  const buckets = new Map();
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const label = d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
    const entry = { date: label, revenue: 0, bookings: 0, vehiclesSet: new Set() };
    buckets.set(key, entry);
    days.push(entry);
  }

  bookings.forEach(b => {
    if (b.status === 'cancelled') return;
    const dt = new Date(b.createdAt || b.entry || Date.now());
    if (Number.isNaN(dt.getTime())) return;
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const bucket = buckets.get(key);
    if (!bucket) return;
    bucket.revenue += Number(b.fee) || 0;
    bucket.bookings += 1;
    if (b.plate) bucket.vehiclesSet.add(b.plate);
  });

  return days.map(({ date, revenue, bookings: count, vehiclesSet }) => ({
    date,
    revenue: Math.round(revenue),
    bookings: count,
    vehicles: vehiclesSet.size,
  }));
}

export async function getRevenue() {
  const res = await fetchAPI('/bookings').catch(() => ({ data: [] }));
  return computeRevenueFromBookings((res.data || []).map(mapBooking));
}

export function subscribeToP2P(callback) {
  const load = () => getP2PListings().then(callback);
  load();
  socket.on('p2p:updated', load);
  socket.on('connect', load);
  return () => {
    socket.off('p2p:updated', load);
    socket.off('connect', load);
  };
}

export function subscribeToRates(callback) {
  const load = () => getRates().then(r => r && callback(r)).catch(() => {});
  load();
  socket.on('rates:updated', load);
  socket.on('connect', load);
  return () => {
    socket.off('rates:updated', load);
    socket.off('connect', load);
  };
}

export async function seedFirestoreIfEmpty() {
  // No longer using Firestore
  console.log('Skipping seedFirestoreIfEmpty (using custom backend)');
}

// ─── PAYMENTS ─────────────────────────────────────────────────────────────────
export async function createRazorpayOrder(amount) {
  const res = await fetchAPI('/payments/create-order', {
    method: 'POST',
    body: JSON.stringify({ amount })
  });
  return res.order;
}

export async function verifyRazorpaySignature(paymentData) {
  const res = await fetchAPI('/payments/verify-signature', {
    method: 'POST',
    body: JSON.stringify(paymentData)
  });
  return res.success;
}

// ─── P2P MARKETPLACE ─────────────────────────────────────────────────────────
export async function getP2PListings() {
  try {
    const res = await fetchAPI('/p2p');
    return res.data || [];
  } catch (e) {
    console.error("Error fetching p2p:", e);
    return [];
  }
}

export async function createP2PListing(listingData) {
  const res = await fetchAPI('/p2p', {
    method: 'POST',
    body: JSON.stringify(listingData)
  });
  return res.data;
}

export async function submitP2PReview(listingId, reviewData) {
  const res = await fetchAPI(`/p2p/${listingId}/review`, {
    method: 'POST',
    body: JSON.stringify(reviewData)
  });
  return res.data;
}

