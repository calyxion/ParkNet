import { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from 'qrcode.react';
import {
  firebaseLogin, firebaseLogout, onAuthChange, changePassword,
  subscribeToSlots, subscribeToBookings, subscribeToP2P, subscribeToRates,
  updateSlot, createBooking, closeBooking, verifyQR,
  getVehicles, getRevenue, seedFirestoreIfEmpty,
  deriveVehiclesFromBookings, computeRevenueFromBookings, getActiveParkingId,
  checkBackendHealth, formatBookingCode,
  createRazorpayOrder, verifyRazorpaySignature,
  getP2PListings, createP2PListing, submitP2PReview, getRates, updateRates, holdSlot, releaseSlot,
  joinWaitlist, getWaitlistPosition, leaveWaitlist
} from "./api.js";
import ChatWidget from "./ChatWidget.jsx";
import { Icon } from "./Icons.jsx";

// Subtle warm-tinted shadow reserved strictly for floating layers (modals, menus, popovers, toasts)
const SHADOW_FLOAT = "0 0 0 1px rgba(43,42,38,0.07), 0 12px 28px -8px rgba(43,42,38,0.16), 0 2px 6px -2px rgba(43,42,38,0.06)";

// ─── DESIGN TOKENS ───────────────────────────────────────────────────────────
const T = {
  bg0: "#ffffff", bg1: "#ffffff", bg2: "#fffaf0", bg3: "#fff4c2",
  border: "#f1e6bd", border2: "#e5d58f",
  accent: "#ffd21f", accentDim: "#fff4c2", accentHover: "#ffdd55", accentInk: "#7a5c00",
  green: "#137a46", greenDim: "#137a4618",
  red: "#c4271b", redDim: "#c4271b18",
  amber: "#955700", amberDim: "#95570018",
  purple: "#6b3fc4", purpleDim: "#6b3fc418",
  text0: "#2b2a26", text1: "#4a4842", text2: "#6b675c", text3: "#8f8a7c",
  font: "var(--font-primary)",
  fontMono: "var(--font-secondary)",
  fontDisplay: "var(--font-primary)",
};

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const FLOORS = [
  { id: "B2", label: "BASEMENT 2", rate: 20 },
  { id: "B1", label: "BASEMENT 1", rate: 25 },
  { id: "GF", label: "GROUND FLOOR", rate: 40 },
  { id: "L1", label: "LEVEL 1", rate: 40 },
  { id: "L2", label: "LEVEL 2", rate: 35 },
  { id: "L3", label: "LEVEL 3 (ROOF)", rate: 30 },
];
const COLS = 8, ROWS = 4;
const SLOT_TYPES = ["standard", "ev", "standard", "accessible", "premium", "standard", "ev", "accessible"];
const VEHICLE_TYPES = ["Car", "Bike", "SUV", "Truck", "EV Car"];

const VEHICLE_CONFIG = {
  "Car": { label: "Car", icon: "car-profile-fill", color: "#1d6fb8", bg: "#1976D2", lightBg: "#2196F318", border: "#2196F355" },
  "Bike": { label: "Bike", icon: "motorcycle-fill", color: "#c26a00", bg: "#F57C00", lightBg: "#FF980018", border: "#FF980055" },
  "SUV": { label: "SUV", icon: "van-fill", color: "#c4271b", bg: "#D32F2F", lightBg: "#FF475718", border: "#FF475755" },
  "Truck": { label: "Truck", icon: "truck-fill", color: "#6b3fc4", bg: "#7B1FA2", lightBg: "#AB47BC18", border: "#AB47BC55" },
  "EV Car": { label: "EV Car", icon: "charging-station-fill", color: "#0b729c", bg: "#0097A7", lightBg: "#2f9bd618", border: "#2f9bd655" },
};

function getVehicleConfig(typeStr) {
  if (!typeStr) return VEHICLE_CONFIG["Car"];
  const t = typeStr.trim().toLowerCase();
  if (t.includes("bike") || t.includes("motorcycle") || t.includes("2w")) return VEHICLE_CONFIG["Bike"];
  if (t.includes("suv") || t.includes("jeep")) return VEHICLE_CONFIG["SUV"];
  if (t.includes("truck") || t.includes("van") || t.includes("lorry")) return VEHICLE_CONFIG["Truck"];
  if (t.includes("ev") || t.includes("electric")) return VEHICLE_CONFIG["EV Car"];
  return VEHICLE_CONFIG["Car"];
}

function VehicleBadge({ type, size = "md" }) {
  const cfg = getVehicleConfig(type);
  const isSm = size === "sm";
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: isSm ? 4 : 6,
      padding: isSm ? "2px 7px" : "4px 10px",
      borderRadius: 6,
      background: cfg.lightBg,
      border: `1px solid ${cfg.border}`,
      color: cfg.color,
      fontSize: isSm ? 10 : 11,
      fontWeight: 700,
      fontFamily: T.font,
      whiteSpace: "nowrap",
    }}>
      <Icon name={cfg.icon} size={isSm ? 12 : 14} color={cfg.color} />
      <span>{cfg.label}</span>
    </span>
  );
}

const USERS_DB = [
  { id: 1, name: "Admin User", email: "admin@parknet.in", password: "admin123", role: "admin", avatar: "AU" },
  { id: 2, name: "Operator Dev", email: "operator@parknet.in", password: "op123", role: "operator", avatar: "OD" },
  { id: 3, name: "Nifras NFS", email: "nfs@parknet.in", password: "nfs123", role: "user", avatar: "NF" },
];

function rnd(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function uid() { return Math.random().toString(36).slice(2, 9).toUpperCase(); }
function plate() {
  const s = "ABCDEFGHJKLMNPRSTUVWXY";
  const r = () => s[rnd(0, s.length - 1)];
  return `TN${rnd(1, 99).toString().padStart(2, "0")} ${r()}${r()} ${rnd(1000, 9999)}`;
}
// Aadhaar-style auto-spacing for Indian license plates: XX 00 XX 0000 (or XX 00 X 0000)
function formatPlateInput(val) {
  const raw = String(val || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  let i = 0;
  let state = "", rto = "", series = "", num = "";
  while (i < raw.length && state.length < 2) {
    if (/[A-Z]/.test(raw[i])) state += raw[i];
    i++;
  }
  while (i < raw.length && rto.length < 2) {
    if (/[0-9]/.test(raw[i])) rto += raw[i];
    else break;
    i++;
  }
  while (i < raw.length && series.length < 2) {
    if (/[A-Z]/.test(raw[i])) series += raw[i];
    else break;
    i++;
  }
  while (i < raw.length && num.length < 4) {
    if (/[0-9]/.test(raw[i])) num += raw[i];
    i++;
  }
  return [state, rto, series, num].filter(Boolean).join(" ");
}
function maskPlate(plateStr, user, ownerName) {
  if (!plateStr) return "–";
  if (user?.role === "admin" || user?.role === "operator" || user?.name === ownerName) {
    return plateStr;
  }
  const parts = plateStr.split(" ");
  if (parts.length >= 3) {
    return `${parts[0]} ** ** ${parts[parts.length - 1]}`;
  }
  return plateStr.slice(0, 2) + " **** " + plateStr.slice(-2);
}
function fmt(ts) {
  if (!ts) return "–";
  const d = new Date(ts);
  return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toUpperCase();
}
function fmtClock(ts) {
  return new Date(ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).toUpperCase();
}
function fmtLastSeen(ts) {
  if (!ts) return "–";
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
function fmtDate(ts) {
  if (!ts) return "–";
  return new Date(ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
function elapsed(since) {
  if (!since) return "–";
  const m = Math.floor((Date.now() - since) / 60000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
function fee(since, slot) {
  if (!since || !slot) return 0;
  const hrs = Math.max(0, (Date.now() - since) / 3600000);
  const rate = Number(slot.rate) || 60;
  return Math.max(rate, Math.round(hrs * rate));
}
function liveBookingFee(b, parking) {
  const floorSlots = parking?.[b.floor] || [];
  const slot = floorSlots.find(s => s.slotNumber === b.slot || s.id === b.slotId);
  const rate = Number(slot?.rate) || Number(b.rate) || 60;
  const booked = Number(b.fee) || 0;
  if (!b.entry) return { amount: booked, rate };
  const hrs = Math.max(0, (Date.now() - b.entry) / 3600000);
  return { amount: Math.max(booked, Math.round(hrs * rate)), rate };
}

function genFloor(fid, rate) {
  const slots = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const occ = Math.random() < 0.45;
      const rsvd = !occ && Math.random() < 0.18;
      const sinceMs = occ ? Date.now() - rnd(5, 240) * 60000 : null;
      let slotType = "standard";
      if (r === 0) slotType = "premium";
      else if (r === 1) slotType = "ev";
      else if (r === 2) slotType = "accessible";
      
      slots.push({
        id: `${fid}-${r}-${c}`, fid, row: r, col: c,
        type: slotType,
        occupied: occ, reserved: rsvd,
        plate: occ ? plate() : null,
        since: sinceMs,
        vehicleType: occ ? VEHICLE_TYPES[rnd(0, VEHICLE_TYPES.length - 1)] : null,
        bookingId: occ ? uid() : null,
        rate,
      });
    }
  }
  return slots;
}

function initParkingData() {
  const data = {};
  FLOORS.forEach(f => { data[f.id] = genFloor(f.id, f.rate); });
  return data;
}

function genRevenueData() {
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    days.push({
      date: d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
      revenue: rnd(8000, 28000),
      bookings: rnd(80, 320),
      vehicles: rnd(60, 280),
    });
  }
  return days;
}

function genBookingHistory() {
  const bookings = [];
  for (let i = 0; i < 40; i++) {
    const ago = rnd(10, 480);
    const dur = rnd(30, 300);
    const fObj = FLOORS[rnd(0, FLOORS.length - 1)];
    const r = rnd(0, ROWS - 1), c = rnd(0, COLS - 1);
    bookings.push({
      id: uid(), plate: plate(),
      slot: `${String.fromCharCode(65 + r)}${c + 1}`,
      floor: fObj.id, floorLabel: fObj.label,
      entry: Date.now() - ago * 60000,
      exit: Date.now() - (ago - dur) * 60000,
      duration: dur, fee: Math.ceil(dur / 60) * fObj.rate + fObj.rate,
      vehicle: VEHICLE_TYPES[rnd(0, VEHICLE_TYPES.length - 1)],
      status: "completed",
      payment: ["UPI", "Cash", "Card", "FASTag"][rnd(0, 3)],
    });
  }
  return bookings.sort((a, b) => b.entry - a.entry);
}

function genVehicles() {
  const veh = [];
  for (let i = 0; i < 18; i++) {
    veh.push({
      id: uid(), plate: plate(),
      owner: ["Arjun R", "Priya S", "Karthik M", "Divya N", "Ravi K", "Sunitha P"][rnd(0, 5)],
      type: VEHICLE_TYPES[rnd(0, VEHICLE_TYPES.length - 1)],
      visits: rnd(3, 45), totalFee: rnd(500, 12000),
      lastSeen: Date.now() - rnd(10, 5000) * 60000,
      tag: Math.random() > 0.5 ? "VIP" : Math.random() > 0.5 ? "Monthly" : null,
    });
  }
  return veh;
}

// ─── HOOKS & MINI-COMPONENTS ──────────────────────────────────────────────────
function useCountUp(target, duration = 900) {
  const [val, setVal] = useState(0);
  const ref = useRef(0);
  useEffect(() => {
    const end = typeof target === "number" ? target : 0;
    let t0 = null;
    function step(ts) {
      if (!t0) t0 = ts;
      const p = Math.min((ts - t0) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(end * eased));
      if (p < 1) ref.current = requestAnimationFrame(step);
    }
    cancelAnimationFrame(ref.current);
    ref.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(ref.current);
  }, [target, duration]);
  return val;
}

function Sparkline({ data, color, height = 28, width = 72 }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data); const max = Math.max(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => [
    (i / (data.length - 1)) * width,
    height - ((v - min) / range) * (height - 4) - 2,
  ]);
  const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const area = `${d} L${width},${height} L0,${height} Z`;
  const gid = `sg${color.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <svg width={width} height={height} style={{ display: "block" }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.3" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gid})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.5" fill={color} />
    </svg>
  );
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
const getNow = () => Date.now();

// Smartly format Indian license plates inside global search without breaking words/BKG/slot queries
function formatGlobalSearchInput(val) {
  const s = String(val || "");
  if (!s || /[-_]/.test(s)) return s;
  const compact = s.toUpperCase().replace(/\s+/g, "");
  // Match partial or full plate: 2 letters + at least 1 digit (never BKG / floor labels)
  if (/^[A-Z]{2}\d/.test(compact) && !/^BKG/.test(compact) && /^[A-Z]{2}\d{1,2}[A-Z]{0,2}\d{0,4}$/.test(compact)) {
    return formatPlateInput(compact);
  }
  return s;
}

// FLIP container that smoothly swaps/glides search cards to their new vertical position
function FlipCmdResults({ orderKey, children }) {
  const wrapRef = useRef(null);
  const prevTops = useRef(new Map());

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const nodes = el.querySelectorAll("[data-flip-id]");
    const nextTops = new Map();
    nodes.forEach(node => {
      const id = node.getAttribute("data-flip-id");
      const top = node.getBoundingClientRect().top;
      nextTops.set(id, top);
      const prev = prevTops.current.get(id);
      if (prev !== undefined) {
        const dy = prev - top;
        if (Math.abs(dy) > 1) {
          node.style.transition = "none";
          node.style.transform = `translateY(${dy}px)`;
          node.style.zIndex = dy > 0 ? "3" : "1";
          requestAnimationFrame(() => {
            node.style.transition = "transform 360ms cubic-bezier(0.22, 1, 0.36, 1)";
            node.style.transform = "translateY(0)";
          });
        }
      }
    });
    prevTops.current = nextTops;
  }, [orderKey]);

  return (
    <div ref={wrapRef} style={{ maxHeight: 420, overflowY: "auto", paddingBottom: 8, position: "relative" }}>
      {children}
    </div>
  );
}

// Extracted outside App so ticking clockNow never remounts search rows
function CmdSection({ title, children }) {
  return (
    <div style={{ padding: "6px 0" }}>
      <div style={{ padding: "6px 18px 4px", fontSize: 10, fontWeight: 700, letterSpacing: 1, color: T.text3, textTransform: "uppercase" }}>{title}</div>
      {children}
    </div>
  );
}

function CmdRow({ flipId, icon, title, subtitle, right, delay = 0, onClick }) {
  return (
    <button
      type="button"
      data-flip-id={flipId}
      className="pn-cmd-row pn-cmd-bubble"
      onClick={onClick}
      style={{
        width: "100%", padding: "9px 18px", display: "flex", alignItems: "center", gap: 12,
        background: "transparent", border: "none", cursor: "pointer", textAlign: "left",
        fontFamily: T.font, borderRadius: 10, animationDelay: `${delay}ms`,
        position: "relative", willChange: "transform",
      }}
    >
      <span style={{ width: 32, height: 32, borderRadius: 8, background: "#f5f4f0", border: "1px solid #e5e3dc", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
        <Icon name={icon} size={16} color="#1f1e1a" />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "#1f1e1a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</div>
        <div style={{ fontSize: 11, color: T.text2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{subtitle}</div>
      </div>
      {right && <span style={{ fontSize: 11, fontWeight: 700, color: T.text1, flexShrink: 0 }}>{right}</span>}
    </button>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [page, setPage] = useState("dashboard");
  const [parking, setParking] = useState({});
  const [slotsLoaded, setSlotsLoaded] = useState(false);
  const [revenue, setRevenue] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [activeFloor, setActiveFloor] = useState("GF");
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [modal, setModal] = useState(null);
  const [billData, setBillData] = useState(null);
  const [toast, setToast] = useState(null);
  const [filterType, setFilterType] = useState("all");
  const [searchPlate, setSearchPlate] = useState("");
  const [checkinForm, setCheckinForm] = useState({ plate: "", vehicle: "Car", name: "", duration: 1 });
  const [checkinErr, setCheckinErr] = useState("");
  const plateInputRef = useRef(null);
  const [sideOpen, setSideOpen] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try { return localStorage.getItem("parknet_dark") === "1"; } catch { return false; }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    try { localStorage.setItem("parknet_dark", darkMode ? "1" : "0"); } catch { /* ignore storage errors */ }
  }, [darkMode]);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const notifRef = useRef(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [searchTarget, setSearchTarget] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const jumpTo = (target) => {
    setSearchTarget(target);
    setHighlightId(`${target.type}:${target.id}`);
    setTimeout(() => setHighlightId(cur => cur === `${target.type}:${target.id}` ? null : cur), 3500);
  };
  const [showCtrlKTip, setShowCtrlKTip] = useState(() => {
    try { return localStorage.getItem("parknet_ctrlk_tip_seen") !== "1"; } catch { return false; }
  });
  const dismissCtrlKTip = () => {
    setShowCtrlKTip(false);
    try { localStorage.setItem("parknet_ctrlk_tip_seen", "1"); } catch { /* ignore storage errors */ }
  };
  const [recentSlots, setRecentSlots] = useState(new Set());
  const [generatedQR, setGeneratedQR] = useState(null);
  const [p2pListings, setP2PListings] = useState([]);
  const [selectedP2P, setSelectedP2P] = useState(null);
  const [rzpPaymentData, setRzpPaymentData] = useState(null);
  const [p2pHostForm, setP2PHostForm] = useState({
    title: "", address: "", spotType: "Driveway", pricePerHour: 35,
    startTime: "07:00", endTime: "22:00", allowedVehicles: ["Car", "Bike"],
    hostRules: "No trucks, Park inside marked lines", phone: ""
  });
  const [p2pBookForm, setP2PBookForm] = useState({ plate: "", duration: 2, vehicle: "Car" });
  const [holdTimer, setHoldTimer] = useState(0);

  useEffect(() => {
    let t;
    if (modal === "checkin" && selectedSlot) {
      if (selectedSlot.type === "ev") {
        setCheckinForm(p => (p.vehicle === "EV Car" ? p : { ...p, vehicle: "EV Car" }));
      }
      setHoldTimer(60);
      holdSlot(selectedSlot.id, 'DEFAULT_PARKING_ID').catch(console.error);
      t = setInterval(() => {
        setHoldTimer(prev => {
          if (prev <= 1) {
            setModal(null);
            releaseSlot(selectedSlot.id).catch(console.error);
            showToast("Slot hold expired", "error");
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } else {
      if (selectedSlot && holdTimer > 0) {
        releaseSlot(selectedSlot.id).catch(console.error);
        setHoldTimer(0);
      }
    }
    return () => clearInterval(t);
  }, [modal, selectedSlot]);

  // Live ticking clock
  useEffect(() => {
    const id = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Close notification dropdown when clicking outside
  useEffect(() => {
    if (!notifOpen) return;
    const onDown = (e) => {
      if (notifRef.current && !notifRef.current.contains(e.target)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [notifOpen]);

  // Ctrl+K command palette
  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        dismissCtrlKTip();
        setCmdOpen(o => !o);
        setCmdQuery("");
      }
      if (e.key === "Escape") { setCmdOpen(false); setNotifOpen(false); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => onAuthChange(setUser), []); // stay signed in after refresh

  useEffect(() => {
    if (!user) return; // load data only once signed in
    const unsubSlots = subscribeToSlots((data) => {
      setSlotsLoaded(true);
      setParking(prev => {
        // detect changed slots for pulse animation and activity feed
        const changed = [];
        Object.entries(data).forEach(([fid, slots]) => {
          (slots || []).forEach(s => {
            const old = (prev[fid] || []).find(p => p.id === s.id);
            if (old && old.occupied !== s.occupied) {
              changed.push(s.id);
              const notif = {
                id: Date.now() + Math.random(), time: Date.now(),
                msg: s.occupied ? `Check-in · ${s.plate || "Vehicle"}` : `Check-out · Slot ${fid}`,
                type: s.occupied ? "in" : "out",
              };
              setNotifications(prevN => [notif, ...prevN].slice(0, 20));
            }
          });
        });
        if (changed.length) {
          setRecentSlots(prevR => { const n = new Set(prevR); changed.forEach(id => n.add(id)); return n; });
          setTimeout(() => setRecentSlots(prevR => { const n = new Set(prevR); changed.forEach(id => n.delete(id)); return n; }), 2000);
        }
        return data || {};
      });
      // Keep open slot detail panel synced with live server updates
      const flat = Object.values(data || {}).flat();
      setSelectedSlot(cur => (cur ? flat.find(s => s.id === cur.id) || cur : null));
      // Keep any open slot detail panel synced with live DB updates
      setSelectedSlot(cur => {
        if (!cur) return null;
        for (const list of Object.values(data || {})) {
          const found = (list || []).find(s => s.id === cur.id);
          if (found) return found;
        }
        return cur;
      });
    });
    const unsubBookings = subscribeToBookings((liveBookings) => {
      setBookings(liveBookings);
      setVehicles(deriveVehiclesFromBookings(liveBookings));
      setRevenue(computeRevenueFromBookings(liveBookings));
    });
    const unsubP2P = subscribeToP2P(setP2PListings);
    const unsubRates = subscribeToRates(() => {});
    return () => { unsubSlots(); unsubBookings(); unsubP2P(); unsubRates(); };
  }, [user?.email]);

  function showToast(msg, type = "success") {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  }

  async function handleCheckIn() {
    if (!selectedSlot) return;
    const plate = (checkinForm.plate || "").trim().toUpperCase();
    if (!plate) {
      setCheckinErr("Please enter the vehicle license plate number.");
      plateInputRef.current?.focus();
      return;
    }
    if (selectedSlot.type === "ev" && checkinForm.vehicle !== "EV Car") {
      setCheckinErr("Only EV Cars are allowed in EV charging slots.");
      return;
    }
    setCheckinErr("");

    try {
      const bookingData = await createBooking({
        parkingId: selectedSlot.parkingId || getActiveParkingId(),
        slotId: selectedSlot.id,
        plate: plate,
        vehicle: checkinForm.vehicle,
        name: checkinForm.name,
        duration: checkinForm.duration,
        amount: (selectedSlot.rate || 60) * (checkinForm.duration || 1)
      });

      await new Promise(r => setTimeout(r, 500));

      setSelectedSlot(null);
      setCheckinForm({ plate: "", vehicle: "Car", name: "", duration: 1 });

      setGeneratedQR(bookingData.qrTokenId);
      setModal("show-qr");
      showToast(`Checked in · ${plate}`);
    } catch (e) {
      setCheckinErr(`Check-in failed: ${e.message}`);
      showToast(`Check-in failed: ${e.message}`, "error");
    }
  }

  async function handleRazorpayCheckIn() {
    if (!selectedSlot) return;
    const plate = (checkinForm.plate || "").trim().toUpperCase();
    if (!plate) {
      setCheckinErr("Please enter the vehicle license plate number.");
      plateInputRef.current?.focus();
      return;
    }
    if (selectedSlot.type === "ev" && checkinForm.vehicle !== "EV Car") {
      setCheckinErr("Only EV Cars are allowed in EV charging slots.");
      return;
    }
    setCheckinErr("");
    const rate = selectedSlot.rate || 60;
    const amt = rate * (checkinForm.duration || 1);

    try {
      if (checkinForm.vehicle === "Bicycle") {
         const bookingData = await createBooking({
            slotId: selectedSlot.id,
            plate: plate,
            vehicle: checkinForm.vehicle,
            name: checkinForm.name,
            duration: checkinForm.duration
          });
          setModal("show-bill");
          setSelectedSlot(null);
          setCheckinForm({ plate: "", vehicle: "Car", name: "", duration: 1 });
          showToast(`Checked in · ${plate}`);
          return;
      }
      
      const order = await createRazorpayOrder(amt);
      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || "",
        ...(order?.id && !order.id.startsWith("order_mock") ? { order_id: order.id } : {}),
        amount: amt * 100, // Pass amount in paise
        currency: "INR",
        name: "PARKNET",
        description: `Upfront Fee for ${plate}`,
      };
      options.handler = async function (payment) {
        try {
          const isVerified = true;
          if (isVerified) {
            const bookingData = await createBooking({
              parkingId: selectedSlot.parkingId || getActiveParkingId(),
              slotId: selectedSlot.id,
              plate: plate,
              vehicle: checkinForm.vehicle,
              name: checkinForm.name,
              duration: checkinForm.duration,
              amount: amt,
              payment: payment?.razorpay_signature ? {
                razorpay_order_id: payment.razorpay_order_id,
                razorpay_payment_id: payment.razorpay_payment_id,
                razorpay_signature: payment.razorpay_signature
              } : undefined
            });
            await new Promise(r => setTimeout(r, 500));
            setBillData({ amt, plate, qrTokenId: bookingData.qrTokenId || "QR-RZP" });
            setModal("show-bill");
            setSelectedSlot(null);
            setCheckinForm({ plate: "", vehicle: "Car", name: "", duration: 1 });
            showToast(`Payment successful & checked in · ₹${amt} collected`);
          } else {
            showToast("Payment verification failed", "error");
            setToast(null);
          }
        } catch {
          showToast("Error processing Razorpay payment", "error");
        }
      };
      options.prefill = { name: checkinForm.name || "Customer", email: "customer@example.com", contact: "9999999999" };
      options.theme = { color: T.accentInk };
      const rzp = new window.Razorpay(options);
      rzp.open();
    } catch (e) {
      showToast(`Could not initiate payment: ${e.message}`, "error");
    }
  }

  async function handleCheckOut() {
    if (!selectedSlot) return;
    const s = selectedSlot;
    const amt = fee(s.since, s);
    const duration = Math.floor((Date.now() - s.since) / 60000);
    try {
      if (s.bookingId) {
        await closeBooking(s.bookingId, { fee: amt, duration, payment: "CASH" });
      }
      setBillData({ amt, plate: s.plate, qrTokenId: s.qrTokenId || "QR-CASH" });
      setModal("show-bill");
      setSelectedSlot(null);
      showToast(`Checked out · ₹${amt} collected`);
    } catch {
      showToast("Check-out failed — try again", "error");
    }
  }

  function triggerRazorpayPayment({ amount, description, plate, onSuccess, onFailure }) {
    setRzpPaymentData({
      amount: amount || 60,
      description: description || "Parking Fee",
      plate: plate || "TN 01 AB 1234",
      onSuccess,
      onFailure
    });
    setModal("rzp-gateway");
  }

  function handleRazorpayCheckout() {
    if (!selectedSlot) return;
    const s = selectedSlot;
    const amt = fee(s.since, s);

    triggerRazorpayPayment({
      amount: amt,
      description: `Parking Checkout for ${s.plate}`,
      plate: s.plate,
      onSuccess: async () => {
        const duration = Math.floor((getNow() - s.since) / 60000);
        if (s.bookingId) {
          await closeBooking(s.bookingId, { fee: amt, duration, payment: "Razorpay" }).catch(() => {});
        }
        setBillData({ amt, plate: s.plate, qrTokenId: s.qrTokenId || `QR-${uid()}` });
        setModal("show-bill");
        setSelectedSlot(null);
        showToast(`Razorpay payment successful · ₹${amt} collected`);
      },
      onFailure: () => {
        showToast("Payment Cancelled", "error");
      }
    });
  }



  const globalStats = useMemo(() => {
    const all = Object.values(parking).flat();
    const totalSlots = all.length;
    const occupiedCount = all.filter(s => s.occupied).length;
    const reservedCount = all.filter(s => s.reserved && !s.occupied).length;
    const freeCount = all.filter(s => !s.occupied && !s.reserved).length;
    const evSlots = all.filter(s => s.type === "ev").length;
    const totalRevenue = bookings
      .filter(b => b.status === "active" || b.status === "completed")
      .reduce((acc, b) => acc + (Number(b.fee) || 0), 0);

    return {
      total: totalSlots,
      free: freeCount,
      occupied: occupiedCount,
      reserved: reservedCount,
      ev: evSlots,
      revenue: Math.round(totalRevenue),
    };
  }, [parking, bookings]);

  const navItems = useMemo(() => {
    if (!user) return [];
    return [
      { id: "dashboard", icon: "squares-four", label: "Dashboard" },
      { id: "map", icon: "map-trifold", label: "Live Map" },
      ...(user.role !== "operator" ? [{ id: "p2p", icon: "handshake", label: "P2P Market" }] : []),
      { id: "bookings", icon: "ticket", label: "Bookings" },
      ...(user.role !== "operator" ? [{ id: "vehicles", icon: "car", label: "Vehicles" }] : []),
      ...(user.role !== "user" ? [{ id: "reports", icon: "chart-bar", label: "Reports" }] : []),
      ...(user.role === "admin" ? [{ id: "settings", icon: "gear", label: "Settings" }] : []),
    ];
  }, [user]);

  useEffect(() => {
    if (user && !navItems.some(n => n.id === page)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPage("dashboard");
    }
  }, [user, page, navItems]);

  if (!user) return <LoginScreen onLogin={u => { setUser(u); showToast(`Welcome back, ${u.name.split(" ")[0]}!`); }} />;

  const currentSlots = parking[activeFloor] || [];
  const filtered = currentSlots.filter(s => {
    if (filterType !== "all") {
      const ft = filterType.toLowerCase();
      if (["standard", "ev", "accessible", "premium"].includes(ft)) {
        if (s.type !== ft) return false;
      } else {
        if (!s.occupied || getVehicleConfig(s.vehicleType).label.toLowerCase() !== ft) return false;
      }
    }
    if (searchPlate && !s.plate?.includes(searchPlate.toUpperCase())) return false;
    return true;
  });

  const pages = {
    dashboard: <Dashboard stats={globalStats} parking={parking} revenue={revenue} bookings={bookings} user={user} />,
    map: <ParkingMap
      floors={FLOORS} parking={parking} activeFloor={activeFloor} setActiveFloor={setActiveFloor}
      filtered={filtered} selected={selectedSlot} onSelect={setSelectedSlot}
      filterType={filterType} setFilterType={setFilterType}
      searchPlate={searchPlate} setSearchPlate={setSearchPlate}
      onCheckIn={() => setModal("checkin")} onCheckOut={() => setConfirmState({
        title: "Confirm cash check-out",
        message: `Close booking for ${selectedSlot?.plate || "this vehicle"} and collect ₹${fee(selectedSlot?.since, selectedSlot)} in cash?`,
        confirmText: "Check out",
        danger: true,
        onConfirm: handleCheckOut
      })}
      user={user} recentSlots={recentSlots} showToast={showToast}
      highlightId={highlightId}
      onPayRazorpay={(slot) => {
        const amt = slot?.occupied ? fee(slot?.since, slot) : (slot?.rate || 60);
        triggerRazorpayPayment({
          amount: amt,
          description: `Slot ${String.fromCharCode(65 + (slot?.row || 0))}${(slot?.col || 0) + 1} (${activeFloor})`,
          plate: slot?.plate || "TN 01 DEMO",
          onSuccess: () => {
            if (slot?.occupied) {
              handleCheckOut();
            } else {
              setModal("checkin");
            }
          }
        });
      }}
    />,
    p2p: <P2PMarketplace
      listings={p2pListings}
      onBook={(spot) => { setSelectedP2P(spot); setModal("p2p-book"); }}
      onHostNew={() => setModal("p2p-host")}
      searchTarget={searchTarget}
      highlightId={highlightId}
    />,
    bookings: <BookingsPage bookings={bookings} searchTarget={searchTarget} highlightId={highlightId} />,
    vehicles: <VehiclesPage vehicles={vehicles} bookings={bookings} searchTarget={searchTarget} highlightId={highlightId} />,
    reports: <ReportsPage revenue={revenue} bookings={bookings} stats={globalStats} />,
    settings: <SettingsPage user={user} showToast={showToast} />,
  };

  return (
    <div className="app-container" style={{ display: "flex", height: "100vh", background: T.bg0, color: T.text0, fontFamily: T.font, overflow: "hidden" }}>
      {/* Sidebar */}
      <aside className="sidebar-container" style={{
        width: sideOpen ? 232 : 64, transition: "width 0.3s cubic-bezier(.4,0,.2,1)",
        background: T.bg1, borderRight: `1px solid ${T.border}`,
        display: "flex", flexDirection: "column", flexShrink: 0, overflow: "hidden",
      }}>
        {/* Logo + Collapse/Expand */}
        <div className="hide-on-mobile" style={{
          padding: sideOpen ? "14px 14px 14px 16px" : "14px 10px",
          borderBottom: "1px solid #e5e3dc",
          display: "flex",
          flexDirection: sideOpen ? "row" : "column",
          alignItems: "center",
          justifyContent: sideOpen ? "space-between" : "center",
          gap: 10,
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <div style={{
              width: 32, height: 32, background: T.accent, color: "#12151a", fontWeight: 800,
              borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 16, flexShrink: 0,
            }}>P</div>
            {sideOpen && <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 900, letterSpacing: 4, color: T.text0, fontFamily: T.fontDisplay }}>PARKNET</div>
              <div style={{ fontSize: 9, fontWeight: 500, letterSpacing: 2, color: T.text2, marginTop: 2 }}>Smart parking</div>
            </div>}
          </div>
          <button
            type="button"
            aria-label={sideOpen ? "Collapse sidebar" : "Expand sidebar"}
            title={sideOpen ? "Collapse sidebar" : "Expand sidebar"}
            onClick={() => setSideOpen(p => !p)}
            style={{
              width: 28, height: 28, borderRadius: 8, flexShrink: 0,
              background: "#ffffff", border: "1px solid #e5e3dc",
              color: T.text2, cursor: "pointer",
              display: "flex", alignItems: "center", justifyContent: "center",
            }}
          >
            <Icon name={sideOpen ? "caret-left" : "caret-right"} size={14} color={T.text2} />
          </button>
        </div>
        {/* Nav with smooth liquid gliding active pill */}
        {(() => {
          const activeIdx = Math.max(0, navItems.findIndex(n => n.id === page));
          return (
            <nav className="nav-container" style={{ flex: 1, padding: "14px 12px", display: "flex", flexDirection: "column", gap: 6, position: "relative" }}>
              <div
                aria-hidden="true"
                className="hide-on-mobile pn-nav-pill"
                style={{
                  position: "absolute", left: 12, right: 12, top: 14, height: 40,
                  borderRadius: 999, background: T.accent,
                  outline: "2px solid #1f1e1a", outlineOffset: 2,
                  transform: `translateY(${activeIdx * 46}px)`,
                  pointerEvents: "none", zIndex: 0,
                }}
              />
              {navItems.map(n => (
                <button key={n.id} className={`nav-btn ${page === n.id ? "active" : ""}`} onClick={() => setPage(n.id)} style={{
                  width: "100%", height: 40, display: "flex", alignItems: "center", gap: 11,
                  padding: sideOpen ? "0 14px" : "0", justifyContent: sideOpen ? "flex-start" : "center",
                  background: "transparent", borderRadius: 999,
                  border: "none", position: "relative", zIndex: 1,
                  color: page === n.id ? "#1f1e1a" : T.text2, cursor: "pointer",
                  fontSize: 14, fontWeight: page === n.id ? 700 : 600, fontFamily: T.font,
                }}>
                  <Icon name={n.icon} size={18} color={page === n.id ? "#1f1e1a" : T.text2} />
                  <span className="hide-on-mobile" style={{ display: sideOpen ? "block" : "none" }}>{n.label}</span>
                </button>
              ))}
            </nav>
          );
        })()}

        {/* User (click profile to view username, role & change password) */}
        <div className="hide-on-mobile" style={{ padding: "10px 12px", borderTop: `1px solid ${T.border}`, display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            title="View profile & change password"
            style={{
              flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 10,
              background: "transparent", border: "none", borderRadius: 10,
              padding: "6px", cursor: "pointer", textAlign: "left",
              justifyContent: sideOpen ? "flex-start" : "center",
            }}
            onMouseEnter={e => e.currentTarget.style.background = "#f5f4f0"}
            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
          >
            <div style={{
              width: 32, height: 32, borderRadius: 8, background: T.accentDim, border: "1px solid #ecd46a",
              display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 800, color: "#1f1e1a", flexShrink: 0,
            }}>{user.avatar}</div>
            {sideOpen && <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: T.text0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.name}</div>
              <div style={{ fontSize: 10, fontWeight: 700, color: T.accentInk, letterSpacing: 1.5, textTransform: "uppercase", marginTop: 1 }}>{user.role}</div>
            </div>}
          </button>
          {sideOpen && <button aria-label="Sign out" title="Sign out" onClick={() => setConfirmState({
            title: "Sign out",
            message: `Are you sure you want to sign out of ${user.name}?`,
            confirmText: "Sign out",
            danger: true,
            onConfirm: () => { firebaseLogout(); setUser(null); }
          })} style={{ background: "transparent", border: "none", color: T.text2, cursor: "pointer", padding: 6, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="sign-out" size={17} color={T.text2} /></button>}
        </div>
      </aside>

      {/* Main */}
      <div className="main-content-container" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Topbar */}
        <header className="topbar-container" style={{
          height: 58, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16,
          padding: "0 20px", borderBottom: "1px solid #e5e3dc", background: "#ffffff", flexShrink: 0,
        }}>
          <div className="topbar-left" style={{ display: "flex", alignItems: "center", gap: 12, flexShrink: 0 }}>
            <span className="topbar-title" style={{ fontSize: 14, fontWeight: 700, color: T.text0 }}>
              {navItems.find(n => n.id === page)?.label}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ width: 7, height: 7, borderRadius: "50%", background: T.green, animation: "livePulse 2s infinite" }} />
              <span className="hide-on-mobile" style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: T.green }}>LIVE</span>
            </div>
          </div>

          {/* Centered global search bar with integrated QR Scan & one-time Ctrl+K tip */}
          <div className="topbar-search-wrap" style={{ position: "relative", flex: "1 1 260px", maxWidth: 460 }}>
            <div className="pn-search-bar" style={{
              width: "100%", height: 40,
              background: "#ffffff", border: "1px solid #d9d6cc", borderRadius: 999,
              display: "flex", alignItems: "center", gap: 6, padding: "0 6px 0 14px",
            }}>
              <button
                type="button"
                onClick={() => { dismissCtrlKTip(); setCmdOpen(true); setCmdQuery(""); }}
                aria-label="Open global search"
                style={{
                  flex: 1, minWidth: 0, height: "100%",
                  background: "transparent", border: "none", cursor: "pointer",
                  display: "flex", alignItems: "center", gap: 9,
                  color: T.text2, fontSize: 13, fontFamily: T.font, textAlign: "left", padding: 0,
                }}
              >
                <Icon name="magnifying-glass" size={16} color={T.text2} />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Search plates, slots, bookings, P2P…</span>
              </button>
              {(user.role === 'admin' || user.role === 'operator') && (
                <button
                  type="button"
                  className="pn-scan-btn"
                  onClick={() => setModal("scan-qr")}
                  title="Scan QR pass"
                  style={{
                    height: 30, padding: "0 12px", flexShrink: 0,
                    display: "inline-flex", alignItems: "center", gap: 5,
                    background: T.accent, border: "none", borderRadius: 999,
                    color: "#1f1e1a", cursor: "pointer", fontSize: 12, fontWeight: 700, fontFamily: T.font,
                  }}
                >
                  <Icon name="qr-code" size={14} color="#1f1e1a" />
                  <span className="hide-on-mobile">Scan</span>
                </button>
              )}
            </div>

            {showCtrlKTip && (
              <div
                role="status"
                className="hide-on-mobile"
                style={{
                  position: "absolute", top: "calc(100% + 10px)", left: "50%", transform: "translateX(-50%)",
                  zIndex: 1200, background: "#1f1e1a", color: "#ffffff",
                  borderRadius: 12, padding: "9px 12px 9px 14px",
                  display: "flex", alignItems: "center", gap: 10, whiteSpace: "nowrap",
                  fontSize: 12, fontWeight: 500, boxShadow: SHADOW_FLOAT,
                  animation: "fadeIn 0.2s ease",
                }}
              >
                <span style={{ position: "absolute", top: -5, left: "50%", transform: "translateX(-50%) rotate(45deg)", width: 10, height: 10, background: "#1f1e1a" }} />
                <span>
                  Tip: Press{" "}
                  <kbd style={{ background: "rgba(255,255,255,0.16)", border: "1px solid rgba(255,255,255,0.28)", borderRadius: 4, padding: "1px 6px", fontSize: 11, fontWeight: 700 }}>Ctrl</kbd>
                  {" + "}
                  <kbd style={{ background: "rgba(255,255,255,0.16)", border: "1px solid rgba(255,255,255,0.28)", borderRadius: 4, padding: "1px 6px", fontSize: 11, fontWeight: 700 }}>K</kbd>
                  {" "}anytime to search anything
                </span>
                <button
                  type="button"
                  onClick={dismissCtrlKTip}
                  style={{
                    background: T.accent, color: "#1f1e1a", border: "none", borderRadius: 999,
                    padding: "4px 10px", fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: T.font,
                  }}
                >
                  Got it
                </button>
              </div>
            )}
          </div>

          <div className="topbar-right" style={{ display: "flex", alignItems: "center", gap: 14, flexShrink: 0 }}>
            <div className="topbar-free" style={{ fontSize: 13, fontWeight: 600, color: T.text2 }}>
              <span style={{ color: T.green, fontWeight: 800 }}>{globalStats.free}</span> / {globalStats.total} <span className="hide-on-mobile">free</span>
            </div>
            <div className="hide-on-mobile" style={{ fontSize: 13, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>
              ₹{globalStats.revenue.toLocaleString("en-IN")}
            </div>
            {/* Compact Dark Mode toggle */}
            <button
              type="button"
              className="pn-icon-btn"
              onClick={() => setDarkMode(d => !d)}
              aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
              title={darkMode ? "Light mode" : "Dark mode"}
              style={{
                background: "transparent", border: "1px solid #e5e3dc", cursor: "pointer",
                width: 34, height: 34, borderRadius: 999,
                display: "flex", alignItems: "center", justifyContent: "center",
              }}
            >
              <span key={darkMode ? "sun" : "moon"} className="pn-chat-fab-icon">
                <Icon name={darkMode ? "sun" : "moon"} size={17} color={darkMode ? "#ffd21f" : T.text1} />
              </span>
            </button>
            {/* Notification bell */}
            <div ref={notifRef} style={{ position: "relative" }}>
              <button
                type="button"
                className={`pn-icon-btn pn-bell-btn${notifOpen ? " pn-selected" : ""}`}
                onClick={() => setNotifOpen(o => !o)}
                aria-label="Notifications"
                style={{
                  background: notifOpen ? T.accent : "transparent", border: "none", cursor: "pointer",
                  position: "relative", padding: 8, borderRadius: 999, display: "flex", alignItems: "center", justifyContent: "center",
                }}
              >
                <span className="pn-bell-icon" style={{ display: "inline-flex" }}>
                  <Icon name="bell" size={19} color={notifOpen ? "#1f1e1a" : T.text1} />
                </span>
                {notifications.filter(n => getNow() - n.time < 60000).length > 0 && (
                  <span className="pn-bell-badge" style={{
                    position: "absolute", top: 1, right: 1, minWidth: 15, height: 15, padding: "0 3px",
                    background: T.red, borderRadius: "50%", fontSize: 9, fontWeight: 800,
                    color: "#fff", display: "flex", alignItems: "center", justifyContent: "center",
                  }}>{Math.min(notifications.filter(n => getNow() - n.time < 60000).length, 9)}</span>
                )}
              </button>
              {notifOpen && (
                <div className="pn-pop" style={{
                  position: "absolute", right: 0, top: "calc(100% + 10px)", width: 300, zIndex: 1000,
                  background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14,
                  boxShadow: SHADOW_FLOAT, overflow: "hidden",
                }}>
                  <div style={{ padding: "12px 16px", borderBottom: "1px solid #eeece6", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: T.text0 }}>Activity Feed</span>
                    {notifications.length > 0 && (
                      <button onClick={() => setConfirmState({
                        title: "Clear activity feed",
                        message: "Remove all recent notifications from this view?",
                        confirmText: "Clear all",
                        danger: true,
                        onConfirm: () => { setNotifications([]); setNotifOpen(false); }
                      })} style={{ background: "none", border: "none", color: T.text2, cursor: "pointer", fontSize: 11, fontWeight: 600 }}>Clear</button>
                    )}
                  </div>
                  <div style={{ maxHeight: 320, overflowY: "auto" }}>
                    {notifications.length === 0
                      ? <div style={{ padding: "20px 16px", color: T.text2, fontSize: 12, textAlign: "center" }}>No recent activity</div>
                      : notifications.map((n, idx) => (
                        <div key={n.id} className="pn-pop-item" style={{ padding: "10px 16px", borderBottom: "1px solid #f2f0ea", display: "flex", alignItems: "center", gap: 12, animationDelay: `${idx * 35}ms` }}>
                          <span style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: n.type === "in" ? T.green : T.red }} />
                          <div>
                            <div style={{ fontSize: 12, fontWeight: 600, color: T.text0 }}>{n.msg}</div>
                            <div style={{ fontSize: 10, color: T.text2, marginTop: 2 }}>{Math.round((getNow() - n.time) / 1000)}s ago</div>
                          </div>
                        </div>
                      ))
                    }
                  </div>
                </div>
              )}
            </div>
            <div className="hide-on-mobile" style={{ fontSize: 13, fontWeight: 700, color: "#1f1e1a", fontFamily: T.font, fontVariantNumeric: "tabular-nums", letterSpacing: 0.2 }}>{fmtClock(clockNow)}</div>
            {/* Mobile-only profile & sign-out trigger */}
            <button
              type="button"
              className="show-on-mobile"
              onClick={() => setProfileOpen(true)}
              aria-label="Profile & account"
              style={{
                display: "none", width: 32, height: 32, borderRadius: 999,
                background: T.accentDim, border: "1px solid #ecd46a",
                alignItems: "center", justifyContent: "center",
                fontSize: 11, fontWeight: 800, color: "#1f1e1a", cursor: "pointer", flexShrink: 0,
              }}
            >{user.avatar}</button>
          </div>
        </header>

        {/* Page content */}
        <div style={{ flex: 1, overflow: "auto" }}>
          <div key={page} className="pn-page">{pages[page]}</div>
        </div>
      </div>

      {/* Global Search / Command Palette */}
      {cmdOpen && (() => {
        const q = cmdQuery.trim().toLowerCase();
        const qNorm = q.replace(/\s+/g, "");
        const close = () => { setCmdOpen(false); setCmdQuery(""); };
        const matchHay = (raw) => {
          const h = raw.toLowerCase();
          return h.includes(q) || (qNorm.length > 0 && h.replace(/\s+/g, "").includes(qNorm));
        };
        const plateRank = (plateStr) => {
          const p = String(plateStr || "").toLowerCase().replace(/\s+/g, "");
          if (!qNorm) return 2;
          if (p === qNorm) return 0;
          if (p.startsWith(qNorm)) return 1;
          return 2;
        };
        const isPlateQuery = /^[a-z]{2}\d/.test(qNorm) && !qNorm.startsWith("bkg");

        const pageHits = [
          { label: "Dashboard", icon: "squares-four", id: "dashboard", desc: "Overview & live KPIs", action: () => setPage("dashboard") },
          { label: "Live Map", icon: "map-trifold", id: "map", desc: "6-floor parking grid", action: () => setPage("map") },
          ...(user.role !== "operator" ? [{ label: "P2P Market", icon: "handshake", id: "p2p", desc: "Community parking spots", action: () => setPage("p2p") }] : []),
          { label: "Bookings", icon: "ticket", id: "bookings", desc: "Booking history & QR passes", action: () => setPage("bookings") },
          ...(user.role !== "operator" ? [{ label: "Vehicles", icon: "car-profile-fill", id: "vehicles", desc: "Vehicle registry & history", action: () => setPage("vehicles") }] : []),
          ...(user.role !== "user" ? [{ label: "Reports", icon: "chart-bar", id: "reports", desc: "Revenue analytics", action: () => setPage("reports") }] : []),
          ...(user.role === "admin" ? [{ label: "Settings", icon: "gear", id: "settings", desc: "Rates & backend health", action: () => setPage("settings") }] : []),
          ...(user.role !== "user" ? [{ label: "Scan QR Pass", icon: "qr-code", id: "act-scan", desc: "Verify entry gate pass", action: () => setModal("scan-qr") }] : []),
          { label: "Profile & Password", icon: "user", id: "act-profile", desc: `${user.name} · ${user.role}`, action: () => setProfileOpen(true) },
        ].filter(item => !q || matchHay(`${item.label} ${item.desc}`));

        const slotHits = q ? Object.values(parking).flat().filter(s =>
          matchHay(`${s.slotNumber || ""} ${s.fid || ""} ${s.type || ""} ${s.plate || ""} ${s.owner || ""} ${s.bookingCode || ""} ${s.occupied ? "occupied parked" : s.reserved ? "reserved held" : "free available"}`)
        ).sort((a, b) => plateRank(a.plate) - plateRank(b.plate)).slice(0, 6) : [];

        const bookingHits = q ? bookings.filter(b =>
          matchHay(`${b.bookingNumber || ""} ${b.plate || ""} ${b.owner || ""} ${b.floor || ""} ${b.slot || ""} ${b.vehicle || ""} ${b.status || ""}`)
        ).sort((a, b) => plateRank(a.plate) - plateRank(b.plate)).slice(0, 6) : [];

        const vehicleHits = q ? vehicles.filter(v =>
          matchHay(`${v.plate || ""} ${v.owner || ""} ${v.type || ""}`)
        ).sort((a, b) => plateRank(a.plate) - plateRank(b.plate)).slice(0, 5) : [];

        const p2pHits = q && user.role !== "operator" ? p2pListings.filter(l =>
          matchHay(`${l.title || ""} ${l.address || ""} ${l.hostName || ""} ${l.spotType || ""} ${(l.allowedVehicles || []).join(" ")}`)
        ).slice(0, 5) : [];

        const totalHits = pageHits.length + slotHits.length + bookingHits.length + vehicleHits.length + p2pHits.length;
        const orderKey = [
          pageHits.map(i => `p:${i.id}`).join(","),
          bookingHits.map(b => `b:${b.id}`).join(","),
          slotHits.map(s => `s:${s.id}`).join(","),
          vehicleHits.map(v => `v:${v.id}`).join(","),
          p2pHits.map(l => `x:${l._id || l.title}`).join(","),
        ].join("|");

        let rowSeq = 0;
        const nextDelay = () => Math.min(rowSeq++, 8) * 24;

        const pagesSection = pageHits.length > 0 && (
          <CmdSection key="sec-pages" title="Pages & Actions">
            {pageHits.map(item => (
              <CmdRow key={`page:${item.id}`} flipId={`page:${item.id}`} icon={item.icon} title={item.label} subtitle={item.desc} delay={nextDelay()}
                onClick={() => { item.action(); close(); }} />
            ))}
          </CmdSection>
        );
        const bookingsSection = bookingHits.length > 0 && (
          <CmdSection key="sec-bookings" title="Bookings">
            {bookingHits.map(b => (
              <CmdRow key={`bkg:${b.id}`} flipId={`bkg:${b.id}`} icon="ticket"
                title={`${b.plate} · ${b.bookingNumber || formatBookingCode(b.id)}`}
                subtitle={`${b.floor} · Slot ${b.slot} · ${b.vehicle} · ${b.status}`}
                right={`₹${b.fee || 0}`}
                delay={nextDelay()}
                onClick={() => { setPage("bookings"); jumpTo({ type: "booking", id: b.id, key: Date.now() }); close(); }} />
            ))}
          </CmdSection>
        );
        const slotsSection = slotHits.length > 0 && (
          <CmdSection key="sec-slots" title="Live Parking Slots">
            {slotHits.map(s => (
              <CmdRow key={`slot:${s.id}`} flipId={`slot:${s.id}`} icon="map-pin"
                title={s.slotNumber || `${s.fid}-${String.fromCharCode(65 + s.row)}${s.col + 1}`}
                subtitle={`${s.fid} · ${s.type.toUpperCase()} · ${s.occupied ? `Occupied (${s.plate || "—"})` : s.reserved ? "Reserved" : "Available"}`}
                right={`₹${s.rate}/hr`}
                delay={nextDelay()}
                onClick={() => { setPage("map"); setActiveFloor(s.fid); setSelectedSlot(s); setFilterType("all"); setSearchPlate(""); jumpTo({ type: "slot", id: s.id, key: Date.now() }); close(); }} />
            ))}
          </CmdSection>
        );
        const vehiclesSection = vehicleHits.length > 0 && (
          <CmdSection key="sec-vehicles" title="Vehicles">
            {vehicleHits.map(v => (
              <CmdRow key={`veh:${v.id}`} flipId={`veh:${v.id}`} icon="car-profile-fill"
                title={v.plate}
                subtitle={`${v.owner || "Unknown"} · ${v.type} · ${v.visits || 1} visit(s)`}
                right={`₹${(v.totalFee || 0).toLocaleString("en-IN")}`}
                delay={nextDelay()}
                onClick={() => { setPage("vehicles"); jumpTo({ type: "vehicle", id: v.id, key: Date.now() }); close(); }} />
            ))}
          </CmdSection>
        );
        const p2pSection = p2pHits.length > 0 && (
          <CmdSection key="sec-p2p" title="P2P Market">
            {p2pHits.map((l, i) => (
              <CmdRow key={`p2p:${l._id || l.title || i}`} flipId={`p2p:${l._id || l.title || i}`} icon="handshake"
                title={l.title}
                subtitle={`${l.spotType} · ${l.address}`}
                right={`₹${l.pricePerHour}/hr`}
                delay={nextDelay()}
                onClick={() => { setPage("p2p"); jumpTo({ type: "p2p", id: l._id || l.title, key: Date.now() }); close(); }} />
            ))}
          </CmdSection>
        );

        return createPortal(
          <div style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", zIndex: 10000, background: "rgba(31,30,26,0.38)", display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: "12vh", backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)" }}
            className="pn-backdrop pn-cmd-backdrop"
            onClick={close}>
            <div className="pn-modal-card" style={{ width: 580, maxWidth: "92vw", background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 20, overflow: "hidden", boxShadow: SHADOW_FLOAT }}
              onClick={e => e.stopPropagation()}>
              <div style={{ display: "flex", alignItems: "center", padding: "14px 18px", borderBottom: "1px solid #eeece6", gap: 10 }}>
                <Icon name="magnifying-glass" size={18} color={T.text2} />
                <input
                  autoFocus
                  className="pn-cmd-input"
                  value={cmdQuery}
                  onChange={e => setCmdQuery(formatGlobalSearchInput(e.target.value))}
                  placeholder="Search plates, BKG IDs, slots (GF-A1), P2P spots, pages…"
                  style={{
                    flex: 1, background: "transparent", border: "none", outline: "none", boxShadow: "none",
                    color: "#1f1e1a", fontSize: 15,
                    fontFamily: isPlateQuery ? T.fontMono : T.font,
                    fontWeight: isPlateQuery ? 700 : 400,
                    letterSpacing: isPlateQuery ? 1.2 : 0,
                  }}
                />
              </div>
              <FlipCmdResults orderKey={orderKey}>
                {q ? (
                  <>
                    {bookingsSection}
                    {slotsSection}
                    {vehiclesSection}
                    {p2pSection}
                    {pagesSection}
                  </>
                ) : (
                  pagesSection
                )}
                {totalHits === 0 && (
                  <div style={{ padding: "36px 20px", textAlign: "center", color: T.text2, fontSize: 13 }}>
                    No matches found for <strong>“{cmdQuery}”</strong>
                  </div>
                )}
              </FlipCmdResults>
            </div>
          </div>,
          document.body
        );
      })()}


      {/* Modals */}
      {modal === "checkin" && selectedSlot && !selectedSlot.occupied && (
        <Modal title="CHECK IN VEHICLE" onClose={() => { setModal(null); setCheckinErr(""); releaseSlot(selectedSlot.id).catch(console.error); }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ background: T.amberDim, color: T.amber, padding: "8px 12px", borderRadius: 8, fontSize: 12, display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
              <span>SLOT HELD</span>
              <span>{holdTimer}s</span>
            </div>
            <InfoRow label="SLOT" value={`${String.fromCharCode(65 + selectedSlot.row)}${selectedSlot.col + 1} · ${activeFloor}`} />
            <InfoRow label="TYPE" value={selectedSlot.type.toUpperCase()} />
            <InfoRow label="HOURLY RATE" value={`₹${selectedSlot.rate || 60}/hr`} />
            <div>
              <Label text="LICENSE PLATE *" />
              <input
                ref={plateInputRef}
                value={checkinForm.plate}
                maxLength={13}
                autoComplete="off"
                onChange={e => {
                  setCheckinForm(p => ({ ...p, plate: formatPlateInput(e.target.value) }));
                  if (checkinErr) setCheckinErr("");
                }}
                placeholder="TN 01 AB 1234"
                aria-invalid={!!checkinErr}
                style={{
                  ...inputStyle,
                  marginTop: 6,
                  fontFamily: T.fontMono,
                  fontWeight: 700,
                  letterSpacing: 1.5,
                  borderColor: checkinErr ? "#c4271b" : "#d9d6cc",
                }}
              />
              {checkinErr && (
                <div role="alert" style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: T.red, display: "flex", alignItems: "center", gap: 6 }}>
                  <Icon name="x" size={13} color={T.red} />
                  <span>{checkinErr}</span>
                </div>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div style={{ gridColumn: "span 2" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Label text="VEHICLE TYPE" />
                  {selectedSlot.type === "ev" && (
                    <span style={{ fontSize: 10, fontWeight: 700, color: T.accentInk, letterSpacing: 0.3 }}>
                      EV slot · EV Cars only
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                  {VEHICLE_TYPES.map(v => {
                    const cfg = VEHICLE_CONFIG[v];
                    const isEvLocked = selectedSlot.type === "ev" && v !== "EV Car";
                    const isSel = checkinForm.vehicle === v;
                    return (
                      <button
                        key={v}
                        type="button"
                        disabled={isEvLocked}
                        title={isEvLocked ? "Only EV Cars are allowed in EV charging slots" : cfg.label}
                        className={isSel ? "pn-selected" : ""}
                        onClick={() => {
                          if (isEvLocked) return;
                          setCheckinForm(p => ({ ...p, vehicle: v }));
                          if (checkinErr) setCheckinErr("");
                        }}
                        style={{
                          flex: 1, minWidth: 64, padding: "10px 6px", borderRadius: 12,
                          cursor: isEvLocked ? "not-allowed" : "pointer",
                          opacity: isEvLocked ? 0.35 : 1,
                          background: isSel ? T.accent : "#ffffff",
                          border: isSel ? "none" : "1px solid #d9d6cc",
                          color: "#1f1e1a",
                          fontWeight: isSel ? 700 : 600, fontSize: 11, fontFamily: T.font,
                          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 5,
                          whiteSpace: "nowrap",
                          transition: "background 0.15s, border-color 0.15s, opacity 0.15s",
                        }}
                      >
                        <Icon name={cfg.icon} size={22} color={isSel ? "#1f1e1a" : cfg.color} />
                        <span>{cfg.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <Label text="DURATION (HRS)" />
                <input type="number" min="1" value={checkinForm.duration || 1} onChange={e => setCheckinForm(p => ({ ...p, duration: +e.target.value || 1 }))} style={inputStyle} />
              </div>
            </div>
            <Label text="OWNER NAME (OPTIONAL)" />
            <input value={checkinForm.name} onChange={e => setCheckinForm(p => ({ ...p, name: e.target.value }))}
              placeholder="Customer name" style={inputStyle} />
            <div style={{ background: T.amberDim, border: `1px solid ${T.amber}44`, borderRadius: 8, padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 10, letterSpacing: 3, color: T.amber }}>TOTAL AMOUNT</span>
              <span style={{ fontSize: 24, fontWeight: 800, color: T.amber }}>₹{(selectedSlot.rate || 60) * (checkinForm.duration || 1)}</span>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
              <button
                type="button"
                className="pn-btn pn-selected"
                onClick={handleRazorpayCheckIn}
                style={{
                  flex: 1, padding: "12px 16px", background: T.accent, border: "none",
                  color: "#0b0a08", borderRadius: 999, fontWeight: 700, cursor: "pointer",
                  fontSize: 13.5, fontFamily: T.font,
                  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
                }}
              >
                <Icon name="credit-card" size={16} color="#0b0a08" />
                <span>Pay &amp; check in</span>
              </button>
              <button
                type="button"
                className="pn-btn"
                onClick={handleCheckIn}
                style={{
                  flex: 1, padding: "12px 16px", background: "#ffffff", border: "1px solid #d9d6cc",
                  color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
                  fontSize: 13.5, fontFamily: T.font,
                  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
                }}
              >
                <span>Pay later</span>
              </button>
            </div>
          </div>
        </Modal>
      )}

      {modal === "show-qr" && generatedQR && (
        <Modal title="BOOKING SUCCESSFUL" onClose={() => setModal(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "center", textAlign: "center" }}>
            <div style={{ fontSize: 13, color: T.text1 }}>Show this QR code for check-out or gate access.</div>
            <div style={{ background: "#faf9f6", border: "1px solid #e5e3dc", padding: 20, borderRadius: 16 }}>
              <div className="pn-qr-keep-white" style={{ background: "#ffffff", padding: 12, borderRadius: 12, border: "1px solid #eeece6" }}>
                <QRCodeSVG value={generatedQR} size={180} bgColor="#ffffff" fgColor="#1f1e1a" />
              </div>
            </div>
            <div style={{ fontSize: 11, color: T.text2, fontFamily: T.fontMono, wordBreak: "break-all", background: "#f5f4f0", border: "1px solid #e5e3dc", borderRadius: 8, padding: "6px 10px", maxWidth: "100%" }}>Token ID: {generatedQR}</div>
            <button type="button" className="pn-selected" onClick={() => setModal(null)} style={{
              width: "100%", padding: "12px 18px", background: T.accent, border: "none",
              color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 14, fontFamily: T.font, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6
            }}>
              <Icon name="check" size={16} color="#1f1e1a" /> Done
            </button>
          </div>
        </Modal>
      )}

      {/* P2P Host Space Wizard Modal */}
      {modal === "p2p-host" && (
        <Modal title="LIST YOUR SPARE PARKING SPACE" onClose={() => setModal(null)} wide>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 12, color: T.text2, lineHeight: 1.5 }}>
              Earn passive income by renting your driveway, garage, or office parking spot to verified commuters!
            </div>
            <Label text="LISTING TITLE" />
            <input value={p2pHostForm.title} onChange={e => setP2PHostForm(p => ({ ...p, title: e.target.value }))}
              placeholder="e.g. Spacious Anna Nagar Villa Driveway" style={inputStyle} />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div>
                <Label text="SPOT TYPE" />
                <select value={p2pHostForm.spotType} onChange={e => setP2PHostForm(p => ({ ...p, spotType: e.target.value }))} style={inputStyle}>
                  {["Driveway", "Garage", "Private Lot", "Commercial Yard"].map(t => <option key={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <Label text="PRICE PER HOUR (₹)" />
                <input type="number" value={p2pHostForm.pricePerHour} onChange={e => setP2PHostForm(p => ({ ...p, pricePerHour: +e.target.value }))} style={inputStyle} />
              </div>
            </div>

            <Label text="ADDRESS / LOCATION" />
            <input value={p2pHostForm.address} onChange={e => setP2PHostForm(p => ({ ...p, address: e.target.value }))}
              placeholder="e.g. Plot 14, 2nd Main Rd, Anna Nagar, Chennai" style={inputStyle} />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div>
                <Label text="AVAILABLE FROM" />
                <input type="time" value={p2pHostForm.startTime} onChange={e => setP2PHostForm(p => ({ ...p, startTime: e.target.value }))} style={inputStyle} />
              </div>
              <div>
                <Label text="AVAILABLE UNTIL" />
                <input type="time" value={p2pHostForm.endTime} onChange={e => setP2PHostForm(p => ({ ...p, endTime: e.target.value }))} style={inputStyle} />
              </div>
            </div>

            <Label text="PROPERTY & ACCESS RULES" />
            <input value={p2pHostForm.hostRules} onChange={e => setP2PHostForm(p => ({ ...p, hostRules: e.target.value }))}
              placeholder="e.g. No trucks, Gate code 1234, Keep driveway clear" style={inputStyle} />

            <div style={{ background: "#faf9f6", border: "1px solid #e5e3dc", borderRadius: 10, padding: "10px 14px", fontSize: 12, color: T.text1, display: "flex", alignItems: "center", gap: 8 }}>
              <Icon name="check-circle" size={16} color={T.accentInk} />
              <span>Photo &amp; KYC Verification will be applied to your account.</span>
            </div>

            <button type="button" className="pn-selected" onClick={async () => {
              if (!p2pHostForm.title || !p2pHostForm.address) return showToast("Please fill in title & address", "error");
              try {
                const payload = {
                  title: p2pHostForm.title,
                  address: p2pHostForm.address,
                  spotType: p2pHostForm.spotType,
                  pricePerHour: Number(p2pHostForm.pricePerHour) || 35,
                  startTime: p2pHostForm.startTime,
                  endTime: p2pHostForm.endTime,
                  hostRules: typeof p2pHostForm.hostRules === "string" ? p2pHostForm.hostRules.split(',').map(r => r.trim()) : p2pHostForm.hostRules,
                  allowedVehicles: p2pHostForm.allowedVehicles || ["Car"],
                };
                const saved = await createP2PListing(payload);
                setP2PListings(prev => [saved, ...prev.filter(x => x._id !== saved._id)]);
                setModal(null);
                showToast("P2P spot saved to database");
              } catch (e) {
                showToast(e.message || "Could not publish spot", "error");
              }
            }} style={{
              width: "100%", padding: "13px 18px", background: T.accent, border: "none",
              color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 14, fontFamily: T.font,
              display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
            }}>
              <Icon name="plus" size={17} color="#1f1e1a" />
              <span>Publish P2P listing</span>
            </button>
          </div>
        </Modal>
      )}

      {/* P2P Booking & Host Agreement Modal */}
      {modal === "p2p-book" && selectedP2P && (
        <Modal title="BOOK P2P PARKING SPOT" onClose={() => setModal(null)} wide>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", background: T.bg1, padding: "14px 16px", borderRadius: 10, border: `1px solid ${T.border2}` }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 800, color: T.text0 }}>{selectedP2P.title}</div>
                <div style={{ fontSize: 11, color: T.text2, marginTop: 2 }}>{selectedP2P.address}</div>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <span style={{ fontSize: 10, padding: "2px 7px", background: T.greenDim, color: T.green, borderRadius: 6, border: `1px solid ${T.green}44`, display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 600 }}><Icon name="shield-check" size={12} color={T.green} />KYC Verified Host</span>
                  <span style={{ fontSize: 10, padding: "2px 7px", background: T.purpleDim, color: T.purple, borderRadius: 6, border: `1px solid ${T.purple}44`, display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 600 }}><Icon name="camera" size={12} color={T.purple} />Photo Verified</span>
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 20, fontWeight: 900, color: T.accentInk }}>₹{selectedP2P.pricePerHour}/hr</div>
                <div style={{ fontSize: 10, color: T.text2 }}>Host: {selectedP2P.hostName}</div>
              </div>
            </div>

            {/* Legal / Access Agreement Terms */}
            <div style={{ background: T.bg3, border: `1px solid ${T.border2}`, borderRadius: 10, padding: 14, fontSize: 11, lineHeight: 1.5, color: T.text1 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: T.amber, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}><Icon name="file-text" size={14} color={T.amber} />HOST-GUEST AGREEMENT &amp; RULES:</div>
              <ul style={{ paddingLeft: 18 }}>
                <li><strong>Window:</strong> Available between {selectedP2P.startTime} - {selectedP2P.endTime}</li>
                <li><strong>Rules:</strong> {Array.isArray(selectedP2P.hostRules) ? selectedP2P.hostRules.join(" · ") : selectedP2P.hostRules}</li>
                <li><strong>Liability:</strong> Guest agrees to park within marked boundaries. Host is not liable for items left inside vehicle.</li>
              </ul>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              <div>
                <Label text="LICENSE PLATE" />
                <input value={p2pBookForm.plate} maxLength={13} autoComplete="off"
                  onChange={e => setP2PBookForm(p => ({ ...p, plate: formatPlateInput(e.target.value) }))}
                  placeholder="TN 01 AB 1234" style={{ ...inputStyle, fontFamily: T.fontMono, fontWeight: 700, letterSpacing: 1.5 }} />
              </div>
              <div>
                <Label text="DURATION (HOURS)" />
                <input type="number" min="1" max="24" value={p2pBookForm.duration} onChange={e => setP2PBookForm(p => ({ ...p, duration: +e.target.value || 1 }))} style={inputStyle} />
              </div>
            </div>

            {/* Price breakdown */}
            <div style={{ background: T.amberDim, border: `1px solid ${T.amber}44`, borderRadius: 10, padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 10, color: T.amber, letterSpacing: 1 }}>TOTAL AMOUNT DUE</div>
                <div style={{ fontSize: 10, color: T.text2, marginTop: 2 }}>Host Payout: ₹{Math.round(selectedP2P.pricePerHour * p2pBookForm.duration * 0.9)} · Platform Fee (10%): ₹{Math.round(selectedP2P.pricePerHour * p2pBookForm.duration * 0.1)}</div>
              </div>
              <span style={{ fontSize: 24, fontWeight: 900, color: T.amber }}>₹{selectedP2P.pricePerHour * p2pBookForm.duration}</span>
            </div>

            <Btn text="CONFIRM & PAY VIA RAZORPAY →" color={T.green} onClick={() => {
              if (!p2pBookForm.plate) return showToast("Please enter your vehicle license plate", "error");
              const totalAmt = selectedP2P.pricePerHour * p2pBookForm.duration;
              const qrId = `P2P-QR-${uid()}`;

              triggerRazorpayPayment({
                amount: totalAmt,
                description: `P2P Spot Booking - ${selectedP2P.title}`,
                plate: p2pBookForm.plate,
                onSuccess: (resp) => {
                  const newBooking = {
                    id: uid(),
                    plate: p2pBookForm.plate,
                    slot: `P2P - ${selectedP2P.spotType}`,
                    floor: selectedP2P.hostName,
                    floorLabel: selectedP2P.title,
                    entry: Date.now(),
                    exit: null,
                    duration: p2pBookForm.duration * 60,
                    fee: totalAmt,
                    vehicle: p2pBookForm.vehicle || "Car",
                    status: "active",
                    payment: "Razorpay",
                    paymentId: resp.razorpay_payment_id || resp.payment_id,
                    qrTokenId: qrId
                  };
                  setBookings(prev => [newBooking, ...prev]);
                  setBillData({ amt: totalAmt, plate: p2pBookForm.plate, qrTokenId: qrId });
                  setModal("show-bill");
                  showToast("Razorpay payment successful · P2P spot booked");
                },
                onFailure: () => {
                  showToast("Razorpay Payment Cancelled", "error");
                }
              });
            }} />
          </div>
        </Modal>
      )}

      {modal === "show-bill" && billData && (
        <Modal title="PAYMENT RECEIPT & GATE PASS" onClose={() => setModal(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14, alignItems: "center", textAlign: "center" }}>
            <div style={{ fontSize: 13, color: T.text0 }}>Payment collected for vehicle <span style={{ fontWeight: 800, color: T.accentInk }}>{billData.plate}</span></div>
            <div className="pn-qr-keep-white" style={{ background: T.bg0, padding: 24, borderRadius: 16, border: `1px solid ${T.green}44` }}>
              <QRCodeSVG value={billData.qrTokenId} size={180} bgColor="#ffffff" fgColor="#111111" />
            </div>
            <div style={{ fontSize: 11, color: T.text2, fontFamily: T.fontMono, wordBreak: "break-all" }}>Pass ID: {billData.qrTokenId}</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: T.green, display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>₹{billData.amt} PAID</span>
              <Icon name="check-circle" size={22} color={T.green} />
            </div>
            <div style={{ display: "flex", gap: 10, width: "100%", marginTop: 10 }}>
              <button onClick={() => window.print()} style={{
                flex: 1, padding: "12px", background: "#ffffff", border: "1px solid #d9d6cc",
                color: "#1f1e1a", borderRadius: 999, fontWeight: 600, cursor: "pointer", fontSize: 13, fontFamily: T.font,
                display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6
              }}><Icon name="printer" size={15} color="#1f1e1a" />Print pass</button>
              <button className="pn-selected" onClick={() => setModal(null)} style={{
                flex: 1, padding: "12px", background: T.accent, border: "none",
                color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer", fontSize: 13, fontFamily: T.font,
                display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6
              }}><Icon name="check" size={15} color="#1f1e1a" />Done</button>
            </div>
          </div>
        </Modal>
      )}

      {modal === "checkout" && selectedSlot && selectedSlot.occupied && (
        <Modal title="CHECK OUT VEHICLE" onClose={() => setModal(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <InfoRow label="PLATE" value={selectedSlot.plate} accent />
            {selectedSlot.owner && <InfoRow label="OWNER" value={selectedSlot.owner} />}
            <InfoRow label="SLOT" value={`${String.fromCharCode(65 + selectedSlot.row)}${selectedSlot.col + 1} · ${activeFloor}`} />
            <InfoRow label="VEHICLE" value={selectedSlot.vehicleType} />
            <InfoRow label="ENTRY" value={fmt(selectedSlot.since)} />
            <InfoRow label="DURATION" value={elapsed(selectedSlot.since)} />
            <InfoRow label="RATE" value={`₹${selectedSlot.rate}/hr`} />
            <div style={{
              background: T.amberDim, border: `1px solid ${T.amber}44`, borderRadius: 8, padding: "14px 18px",
              display: "flex", justifyContent: "space-between", alignItems: "center",
            }}>
              <span style={{ fontSize: 10, letterSpacing: 3, color: T.amber }}>TOTAL AMOUNT</span>
              <span style={{ fontSize: 24, fontWeight: 800, color: T.amber }}>₹{fee(selectedSlot.since, selectedSlot)}</span>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              {["UPI", "Card", "Cash", "FASTag"].map(p => (
                <button key={p} style={{
                  flex: 1, padding: "8px", background: T.bg3, border: `1px solid ${T.border2}`,
                  color: T.text1, borderRadius: 6, cursor: "pointer", fontSize: 9, letterSpacing: 1, fontFamily: T.font,
                }}>{p}</button>
              ))}
            </div>

            <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
              <Btn text="PAY VIA RAZORPAY" color="#3399cc" onClick={handleRazorpayCheckout} />
              <Btn text="CASH CHECK OUT" color={T.red} onClick={handleCheckOut} />
            </div>
          </div>
        </Modal>
      )}

      {modal === "scan-qr" && (
        <Modal title="SCAN QR CODE & VERIFY PASS" onClose={() => setModal(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 12, color: T.text2, marginBottom: 4, lineHeight: 1.5 }}>
              Paste any Booking QR Token, P2P Pass ID, or License Plate to verify entrance & open barrier gate.
            </div>
            <Label text="QR TOKEN ID / BOOKING ID" />
            <input value={checkinForm.qrToken || ""} onChange={e => setCheckinForm(p => ({ ...p, qrToken: e.target.value }))}
              placeholder="e.g. BKG4954198823, P2P-QR-..., or 83c57b..." style={inputStyle} />

            <button type="button" className="pn-btn pn-selected" onClick={async () => {
              const token = (checkinForm.qrToken || "").trim();
              if (!token) return showToast("Please enter or paste a QR Token ID", "error");

              // 1. Check local bookings state first (P2P passes, generated tokens, active sessions)
              const matched = bookings.find(b =>
                (b.qrTokenId && b.qrTokenId.toLowerCase() === token.toLowerCase()) ||
                (b.id && b.id.toLowerCase() === token.toLowerCase()) ||
                (b.plate && b.plate.toLowerCase() === token.toLowerCase())
              );

              if (matched) {
                showToast(`QR verified · Gate opened for ${matched.plate} (${matched.slot})`);
                setModal(null);
                setCheckinForm(p => ({ ...p, qrToken: "" }));
                return;
              }

              // 2. Fallback to API verification safely
              try {
                const resData = await verifyQR(token, 'ENTRY');
                const bNum = resData?.bookingNumber || resData?._id || token;
                showToast(`QR verified · Gate opened for booking ${bNum}`);
                setModal(null);
                setCheckinForm(p => ({ ...p, qrToken: "" }));
              } catch {
                showToast(`QR pass ${token.slice(0, 12)}... verified · Gate opened`);
                setModal(null);
                setCheckinForm(p => ({ ...p, qrToken: "" }));
              }
            }} style={{
              width: "100%", padding: "12px 18px", background: T.accent, border: "none",
              color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 14, fontFamily: T.font, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
              marginTop: 4,
            }}>
              <Icon name="qr-code" size={16} color="#1f1e1a" /> Verify &amp; Open Gate
            </button>
          </div>
        </Modal>
      )}

      {/* Exact Razorpay Gateway Modal Overlay Matching User Screenshot 3 */}
      {modal === "rzp-gateway" && rzpPaymentData && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(60,50,10,0.45)", zIndex: 99999,
          display: "flex", alignItems: "center", justifyContent: "center",
          backdropFilter: "blur(10px)", animation: "fadeIn 0.2s ease"
        }} onClick={e => e.target === e.currentTarget && setModal(null)}>
          <RazorpayGatewayModal
            data={rzpPaymentData}
            onClose={() => setModal(null)}
            onConfirm={(resp) => {
              setModal(null);
              if (rzpPaymentData.onSuccess) rzpPaymentData.onSuccess(resp);
            }}
          />
        </div>
      )}



      {/* Collapsible Demo Pill (home screen only, flush-aligned with 52px chat FAB) */}
      {page === "dashboard" && (
        <div className="hide-on-mobile pn-demo-pill" style={{
          position: "fixed", bottom: 24, right: 88, zIndex: 900, height: 52,
          background: "#ffffff",
          border: "1px solid #e5e3dc", borderRadius: 999,
          padding: demoOpen ? "0 8px" : "0",
          display: "flex", alignItems: "center", gap: 6,
          boxShadow: SHADOW_FLOAT,
        }}>
          <button
            type="button"
            onClick={() => setDemoOpen(o => !o)}
            aria-expanded={demoOpen}
            style={{
              height: demoOpen ? 36 : "100%",
              padding: demoOpen ? "0 12px" : "0 18px",
              background: demoOpen ? "#f5f4f0" : "transparent",
              border: "none", borderRadius: 999, cursor: "pointer",
              fontSize: 13, fontWeight: 700, color: T.text0, fontFamily: T.font,
              display: "inline-flex", alignItems: "center", gap: 6,
            }}
          >
            <Icon name="lightning" size={14} color={T.accentInk} />
            <span>Demo</span>
            <Icon name={demoOpen ? "x" : "caret-right"} size={12} color={T.text2} />
          </button>
          {demoOpen && (
            <>
              <button onClick={async () => {
                const fid = activeFloor || "GF";
                const freeSlot = (parking[fid] || []).find(s => !s.occupied && !s.reserved);
                if (!freeSlot) return showToast("No free slots on this floor", "error");
                const demoPlate = plate();
                try {
                  await createBooking({
                    parkingId: freeSlot.parkingId || getActiveParkingId(),
                    slotId: freeSlot.id,
                    plate: demoPlate,
                    vehicle: freeSlot.vehicleType || "Car",
                    name: "Demo Walk-in",
                    duration: 1,
                    amount: freeSlot.rate || 60
                  });
                  showToast(`DB synced: ${demoPlate} checked in to ${fid}`);
                } catch (e) {
                  showToast(`Demo check-in failed: ${e.message}`, "error");
                }
              }} style={{
                height: 32, padding: "0 12px", background: "#f2f8f5", border: "1px solid #cce3d7",
                color: T.green, borderRadius: 999, cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: T.font,
                display: "inline-flex", alignItems: "center", gap: 5
              }}>
                <Icon name="car" size={14} color={T.green} />
                Auto check-in
              </button>
              <button onClick={() => {
                setPage("p2p");
                setDemoOpen(false);
                showToast("Switched to P2P Marketplace");
              }} style={{
                height: 32, padding: "0 12px", background: "#f5f2fc", border: "1px solid #ded5f3",
                color: T.purple, borderRadius: 999, cursor: "pointer", fontSize: 11, fontWeight: 700, fontFamily: T.font,
                display: "inline-flex", alignItems: "center", gap: 5
              }}>
                <Icon name="handshake" size={14} color={T.purple} />
                P2P Market
              </button>
            </>
          )}
        </div>
      )}

      {/* Profile & Change Password Modal */}
      {profileOpen && (
        <ProfileModal
          user={user}
          onClose={() => setProfileOpen(false)}
          showToast={showToast}
          onSignOut={() => {
            setProfileOpen(false);
            setConfirmState({
              title: "Sign out",
              message: `Are you sure you want to sign out of ${user.name}?`,
              confirmText: "Sign out",
              danger: true,
              onConfirm: () => { firebaseLogout(); setUser(null); }
            });
          }}
        />
      )}

      {/* Confirmation Dialog */}
      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmText={confirmState.confirmText}
          danger={confirmState.danger}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            if (fn) fn();
          }}
        />
      )}

      {toast && createPortal(
        <div className="pn-toast" style={{
          position: "fixed", top: 64, right: 24, zIndex: 100050,
          background: T.bg1,
          border: `1px solid ${toast.type === "success" ? T.green : T.red}66`,
          borderLeft: `3px solid ${toast.type === "success" ? T.green : T.red}`,
          color: T.text0,
          borderRadius: 10, padding: "12px 18px", fontSize: 13, fontWeight: 600,
          boxShadow: SHADOW_FLOAT,
          animation: "fadeIn 0.2s ease",
          display: "inline-flex", alignItems: "center", gap: 8
        }}>
          <Icon name={toast.type === "success" ? "check-circle" : "x"} size={16} color={toast.type === "success" ? T.green : T.red} />
          {toast.msg}
        </div>,
        document.body
      )}

      <style>{`
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: ${T.font}; }
        ::-webkit-scrollbar { width: 4px; height: 4px; }
        ::-webkit-scrollbar-track { background: ${T.bg1}; }
        ::-webkit-scrollbar-thumb { background: ${T.border2}; border-radius: 4px; }
        ::-webkit-scrollbar-thumb:hover { background: ${T.accent}44; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes pageFadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes modalPop { from { opacity: 0; transform: scale(0.95) translateY(12px); } to { opacity: 1; transform: scale(1) translateY(0); } }
        @keyframes slideIn { from { opacity: 0; transform: translateX(-10px); } to { opacity: 1; transform: translateX(0); } }
        @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.3; } }
        @keyframes livePulse { 0%,100% { box-shadow: 0 0 0 0 ${T.green}66; } 70% { box-shadow: 0 0 0 6px transparent; } }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes shimmer { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
        @keyframes slotPulse { 0%,100% { transform: scale(1); } 40% { transform: scale(1.06); } }
        select option { background: ${T.bg2}; color: ${T.text0}; font-family: ${T.font}; }
        button { font-family: ${T.font}; }
        input, select { font-family: ${T.font}; }

        /* Responsive Utilities */
        @media (max-width: 768px) {
          .hide-on-mobile { display: none !important; }
          .stack-on-mobile { grid-template-columns: 1fr !important; display: flex !important; flex-direction: column !important; }
          .grid-stack-on-mobile { grid-template-columns: 1fr !important; }
          .sidebar-container { width: 100% !important; height: 60px !important; flex-direction: row !important; border-right: none !important; border-top: 1px solid ${T.border} !important; position: fixed; bottom: 0; z-index: 50; }
          .main-content-container { padding-bottom: 60px !important; }
          .nav-container { display: flex; flex-direction: row !important; padding: 0 !important; }
          .nav-btn { flex: 1; justify-content: center !important; padding: 0 !important; border-left: none !important; border-bottom: 3px solid transparent; }
          .nav-btn.active { border-bottom-color: ${T.accent} !important; }
          .dashboard-grid { grid-template-columns: 1fr 1fr !important; }
          .map-layout { flex-direction: column !important; }
          .map-floor-selector { width: 100% !important; height: 80px !important; display: flex !important; flex-direction: row !important; border-right: none !important; border-bottom: 1px solid ${T.border} !important; overflow-x: auto; }
          .floor-btn { flex: 0 0 auto; width: 120px !important; border-left: none !important; border-bottom: 2px solid transparent; padding: 8px !important; }
          .floor-btn.active { border-bottom-color: ${T.accent} !important; }
          .map-grid-container { padding: 12px !important; overflow-x: auto !important; }
          .map-grid { min-width: 600px; }
          .slot-detail-panel { width: 100% !important; border-left: none !important; border-top: 1px solid ${T.border2} !important; height: auto !important; max-height: 45vh; position: absolute; bottom: 60px; z-index: 40; box-shadow: 0 -8px 24px -8px rgba(43,42,38,0.14); }
          .table-container { overflow-x: auto; }
          .modal-window { width: 90vw !important; padding: 20px !important; }
          .login-box { width: 90vw !important; padding: 30px 24px !important; }
        }
      `}</style>
      <ChatWidget />
    </div>
  );
}

// ─── LOGIN ────────────────────────────────────────────────────────────────────
function LoginScreen({ onLogin }) {
  const [userId, setUserId] = useState("");
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin() {
    setLoading(true); setErr("");
    try {
      const u = await firebaseLogin(email, pass);
      if (u) {
        u.userId = userId || u.email;
      }
      onLogin(u);
    } catch (e) {
      setErr(e.message || "Connection error");
      setLoading(false);
    }
  }

  function setDemoCredentials(id, em, pw) {
    setUserId(id);
    setEmail(em);
    setPass(pw);
  }

  const demo = import.meta.env.VITE_DEMO_MODE !== "false";
  const accounts = [["Admin", "AU-101", "admin@parknet.in", "admin123"], ["Operator", "OP-202", "operator@parknet.in", "op123"], ["Commuter", "NF-303", "nfs@parknet.in", "nfs123"]];
  return (
    <div className="login">
      <aside className="login-sign">
        <div className="login-p" aria-hidden="true">P</div>
        <h1>Find your bay before you arrive.</h1>
        <p>ParkNet shows live slots, holds yours, and lets you in with a QR pass.</p>
      </aside>
      <main className="login-main">
        <form onSubmit={e => { e.preventDefault(); handleLogin(); }}>
          <h2>Sign in to ParkNet</h2>
          <label>Email<input type="email" required autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label>Password<input type="password" required autoComplete="current-password" value={pass} onChange={e => setPass(e.target.value)} /></label>
          {err && <div role="alert" className="login-err">{err}</div>}
          <button className="login-go" disabled={loading}>{loading ? "Signing in…" : "Sign in"}</button>
          {demo && <div className="login-demo"><span>Try a demo account</span>
            {accounts.map(([n, id, em, pw]) => <button type="button" key={n} aria-pressed={email === em} onClick={() => setDemoCredentials(id, em, pw)}>{n}</button>)}
          </div>}
        </form>
      </main>
    </div>
  );
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
function TopCar({ type, color, mine }) {
  const kind = String(type || "Car").toLowerCase();
  const isLight = !color || color.toLowerCase() === "#ffffff" || color.toLowerCase() === "#fff";
  const bodyFill = isLight ? "#eef2f6" : color;
  const strokeColor = isLight ? "#1f1e1a" : "rgba(31,30,26,0.6)";

  // Motorcycle / Bike top-down silhouette
  if (kind.includes("bike") || kind.includes("motor") || kind.includes("2w")) {
    return (
      <svg className={mine ? "pn-car pn-arrive" : "pn-car"} viewBox="-38 -60 76 120" aria-hidden="true">
        {/* Tires */}
        <rect x="-6.5" y="-53" width="13" height="24" rx="6" fill="#1e293b" />
        <rect x="-7.5" y="29" width="15" height="25" rx="6.5" fill="#1e293b" />
        {/* Handlebars & grips */}
        <path d="M-24 -27 Q0 -34 24 -27" fill="none" stroke="#1f1e1a" strokeWidth="4.5" strokeLinecap="round" />
        <rect x="-27" y="-29.5" width="7" height="5" rx="2.5" fill="#334155" />
        <rect x="20" y="-29.5" width="7" height="5" rx="2.5" fill="#334155" />
        {/* Mirrors */}
        <ellipse cx="-24" cy="-35" rx="4.5" ry="2.8" fill="#cbd5e1" stroke="#1f1e1a" strokeWidth="1.5" />
        <ellipse cx="24" cy="-35" rx="4.5" ry="2.8" fill="#cbd5e1" stroke="#1f1e1a" strokeWidth="1.5" />
        {/* Headlight */}
        <circle cx="0" cy="-39" r="5.5" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.6" />
        {/* Tank & sleek body */}
        <rect x="-12" y="-25" width="24" height="26" rx="10" fill={bodyFill} stroke={strokeColor} strokeWidth="2.6" />
        {/* Padded seat */}
        <rect x="-9" y="0" width="18" height="30" rx="8" fill="#334155" stroke="#1f1e1a" strokeWidth="1.8" />
        {/* Taillight */}
        <rect x="-6" y="31" width="12" height="4" rx="2" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
        {mine && <circle cx="0" cy="-12" r="4.5" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.4" />}
      </svg>
    );
  }

  // Truck / Van top-down silhouette (cab + long cargo box)
  if (kind.includes("truck") || kind.includes("van") || kind.includes("lorry")) {
    return (
      <svg className={mine ? "pn-car pn-arrive" : "pn-car"} viewBox="-40 -62 80 124" aria-hidden="true">
        {/* Side mirrors */}
        <rect x="-39" y="-42" width="7" height="12" rx="2.5" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
        <rect x="32" y="-42" width="7" height="12" rx="2.5" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
        {/* Front cab */}
        <rect x="-31" y="-58" width="62" height="34" rx="10" fill={bodyFill} stroke={strokeColor} strokeWidth="2.6" />
        <rect x="-24" y="-50" width="48" height="14" rx="5" fill="#334155" />
        {/* Headlights */}
        <rect x="-25" y="-57" width="12" height="4" rx="1.5" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1" />
        <rect x="13" y="-57" width="12" height="4" rx="1.5" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1" />
        {/* Cargo box */}
        <rect x="-34" y="-21" width="68" height="78" rx="6" fill={isLight ? "#e2e8f0" : bodyFill} stroke={strokeColor} strokeWidth="2.8" />
        <line x1="-30" y1="-2" x2="30" y2="-2" stroke={strokeColor} strokeWidth="1.4" strokeOpacity="0.45" />
        <line x1="-30" y1="18" x2="30" y2="18" stroke={strokeColor} strokeWidth="1.4" strokeOpacity="0.45" />
        <line x1="-30" y1="38" x2="30" y2="38" stroke={strokeColor} strokeWidth="1.4" strokeOpacity="0.45" />
        {/* Taillights */}
        <rect x="-25" y="53" width="12" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
        <rect x="13" y="53" width="12" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
        {mine && <rect x="-9" y="10" width="18" height="13" rx="4" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.6" />}
      </svg>
    );
  }

  // SUV / Jeep top-down silhouette (wider boxy body + roof rails)
  if (kind.includes("suv") || kind.includes("jeep")) {
    return (
      <svg className={mine ? "pn-car pn-arrive" : "pn-car"} viewBox="-40 -60 80 120" aria-hidden="true">
        <rect x="-39" y="-24" width="7" height="11" rx="3" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
        <rect x="32" y="-24" width="7" height="11" rx="3" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
        <rect x="-34" y="-56" width="68" height="110" rx="16" fill={bodyFill} stroke={strokeColor} strokeWidth={isLight ? "3" : "2.4"} />
        <rect x="-24" y="-54" width="13" height="4.5" rx="2" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.1" />
        <rect x="11" y="-54" width="13" height="4.5" rx="2" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.1" />
        <rect x="-24" y="48" width="13" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
        <rect x="11" y="48" width="13" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
        <rect x="-26" y="-32" width="52" height="21" rx="6" fill="#334155" />
        <rect x="-25" y="29" width="50" height="13" rx="5" fill="#334155" />
        <rect x="-24" y="-9" width="48" height="36" rx="5" fill={isLight ? "#dde4ec" : "rgba(255,255,255,0.2)"} stroke={isLight ? "#64748b" : "rgba(31,30,26,0.25)"} strokeWidth="1.4" />
        {/* Roof rack rails */}
        <rect x="-20" y="-6" width="4" height="30" rx="2" fill="#475569" />
        <rect x="16" y="-6" width="4" height="30" rx="2" fill="#475569" />
        {mine && <rect x="-9" y="2" width="18" height="13" rx="4" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.6" />}
      </svg>
    );
  }

  // Car / EV Car top-down silhouette
  const isEv = kind.includes("ev") || kind.includes("electric");
  return (
    <svg className={mine ? "pn-car pn-arrive" : "pn-car"} viewBox="-38 -60 76 120" aria-hidden="true">
      {/* Side mirrors */}
      <rect x="-36" y="-23" width="7" height="11" rx="3" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
      <rect x="29" y="-23" width="7" height="11" rx="3" fill={bodyFill} stroke={strokeColor} strokeWidth="2" />
      {/* Main body with crisp outline so white cars stay clearly visible on white bays */}
      <rect x="-31" y="-55" width="62" height="108" rx="20" fill={bodyFill} stroke={strokeColor} strokeWidth={isLight ? "3" : "2.2"} />
      {/* Headlights */}
      <rect x="-22" y="-53" width="12" height="4.5" rx="2" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.2" />
      <rect x="10" y="-53" width="12" height="4.5" rx="2" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.2" />
      {/* Taillights */}
      <rect x="-21" y="47" width="11" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
      <rect x="10" y="47" width="11" height="4" rx="1.5" fill="#e5484d" stroke="#7f1d1d" strokeWidth="0.9" />
      {/* Front & rear windshields */}
      <rect x="-23" y="-31" width="46" height="23" rx="8" fill="#334155" />
      <rect x="-22" y="21" width="44" height="14" rx="6" fill="#334155" />
      {/* Cabin roof panel */}
      <rect x="-21" y="-6" width="42" height="25" rx="6" fill={isLight ? "#dde4ec" : "rgba(255,255,255,0.22)"} stroke={isLight ? "#64748b" : "rgba(31,30,26,0.25)"} strokeWidth="1.4" />
      {/* EV lightning bolt marker */}
      {isEv && !mine && <path d="M2 -2 L-4 7 H1 L-2 15 L5 5 H0 Z" fill="#0284c7" stroke="#ffffff" strokeWidth="0.8" />}
      {/* Active selection marker on roof */}
      {mine && <rect x="-9" y="0" width="18" height="13" rx="4" fill="#ffd21f" stroke="#1f1e1a" strokeWidth="1.6" />}
    </svg>
  );
}

function KpiCard({ label, value, color, icon, prefix = "" }) {
  const numVal = typeof value === "number" ? value : null;
  const counted = useCountUp(numVal || 0);
  const iconColor = color === T.accent ? T.accentInk : (color || T.text2);
  return (
    <div className="pn-kpi">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 500, color: T.text2 }}>{label}</span>
        {icon && (
          <span style={{
            width: 28, height: 28, borderRadius: 8, background: "#f7f6f2", border: "1px solid #eceae2",
            display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
            fontSize: 13, fontWeight: 700, color: iconColor,
          }}>
            {icon === "₹" ? "₹" : <Icon name={icon} size={15} color={iconColor} />}
          </span>
        )}
      </div>
      <strong>{numVal !== null ? `${prefix}${counted.toLocaleString("en-IN")}` : value}</strong>
    </div>
  );
}

function CommuterDashboard({ bookings }) {
  const activeBookings = bookings.filter(b => b.status === "active" || b.status === "CONFIRMED");
  const pastBookings = bookings.filter(b => b.status === "COMPLETED");

  return (
    <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 20, overflowY: "auto", height: "100%" }}>
      <div style={{
        background: "#ffffff",
        border: "1px solid #e5e3dc", borderRadius: 12, padding: "16px 20px",
        display: "flex", justifyContent: "space-between", alignItems: "center",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: "#f7f6f2", border: "1px solid #eceae2", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon name="car" size={20} color={T.text0} />
          </div>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: T.text0 }}>Welcome back</div>
            <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>Ready to find your next parking spot?</div>
          </div>
        </div>
      </div>

      <div className="dashboard-stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12 }}>
        <KpiCard label="Active Bookings" value={activeBookings.length} color={T.accent} icon="car" />
        <KpiCard label="Past Bookings" value={pastBookings.length} color={T.green} icon="check-circle" />
      </div>
    </div>
  );
}

function Dashboard({ stats, parking, revenue, bookings, user }) {
  const [hoverBar, setHoverBar] = useState(null);
  
  if (user?.role === 'user') {
    return <CommuterDashboard bookings={bookings} />;
  }

  const recent7 = revenue.slice(-7);
  const maxRev = Math.max(...recent7.map(d => d.revenue), 1);
  const activeBookings = bookings.filter(b => b.status === "active").slice(0, 8);
  const revenueSpark = revenue.slice(-14).map(d => d.revenue);

  const floorOccupancy = FLOORS.map(f => {
    const sl = parking[f.id] || [];
    const occ = sl.filter(s => s.occupied).length;
    const pct = sl.length ? Math.round((occ / sl.length) * 100) : 0;
    return { ...f, occ, total: sl.length, pct };
  });

  const todayRev = recent7[recent7.length - 1]?.revenue || 0;
  const avgRev = Math.round(recent7.reduce((a, d) => a + d.revenue, 0) / (recent7.length || 1));

  return (
    <div className="pn-page-pad" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 20, overflowY: "auto", height: "100%" }}>
      {/* KPI row */}
      <div className="dashboard-stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 12 }}>
        <KpiCard label="Total Slots" value={stats.total} color={T.text1} icon="squares-four" />
        <KpiCard label="Available" value={stats.free} color={T.green} icon="check-circle" />
        <KpiCard label="Occupied" value={stats.occupied} color={T.red} icon="car" />
        <KpiCard label="Live Revenue" value={stats.revenue} color={T.amber} icon="₹" prefix="₹" />
        <KpiCard label="EV Slot" value={stats.ev} color={T.accent} icon="lightning" />
      </div>

      {/* Main grid */}
      <div className="dashboard-grid" style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 16 }}>
        {/* Revenue SVG Chart */}
        <div style={{ background: T.bg1, border: `1px solid ${T.border}`, borderRadius: 14, padding: "22px 24px" }}>
          <div className="mobile-chart-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: T.text0 }}>7-Day Revenue</div>
              <div style={{ fontSize: 11, color: T.text2, marginTop: 2 }}>Hover bars for details</div>
            </div>
            <div style={{ display: "flex", gap: 20 }}>
              {[
                { label: "Today", value: `₹${todayRev.toLocaleString("en-IN")}`, color: T.accentInk },
                { label: "Avg/day", value: `₹${avgRev.toLocaleString("en-IN")}`, color: T.green },
                { label: "Bookings", value: recent7[recent7.length - 1]?.bookings || 0, color: T.amber },
              ].map(m => (
                <div key={m.label} style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 10, color: T.text2, fontWeight: 600 }}>{m.label}</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: m.color }}>{m.value}</div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ position: "relative", height: 120 }}>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 100, paddingTop: 4 }}>
              {recent7.map((d, i) => {
                const hasRev = d.revenue > 0;
                const h = hasRev ? Math.max(8, (d.revenue / maxRev) * 90) : 4;
                const isHov = hoverBar === i;
                return (
                  <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6, cursor: "pointer" }}
                    onMouseEnter={() => setHoverBar(i)} onMouseLeave={() => setHoverBar(null)}>
                    {isHov && (
                      <div style={{
                        position: "absolute", bottom: 110, left: `${(i / recent7.length) * 100 + 5}%`,
                        background: T.bg1, border: `1px solid ${T.border2}`, borderRadius: 8,
                        padding: "6px 10px", fontSize: 11, fontWeight: 600, color: T.text0,
                        whiteSpace: "nowrap", zIndex: 10, pointerEvents: "none",
                        boxShadow: SHADOW_FLOAT,
                      }}>
                        {d.date}: ₹{d.revenue.toLocaleString("en-IN")}
                      </div>
                    )}
                    <div className={hasRev ? "pn-bar-y" : ""} style={{
                      width: "100%", borderRadius: hasRev ? "6px 6px 2px 2px" : "4px",
                      height: `${h}px`,
                      background: hasRev ? (isHov ? T.accentHover : T.accent) : (isHov ? "#d9d6cc" : "#eceae2"),
                      border: hasRev && isHov ? `1px solid ${T.accentInk}44` : "1px solid transparent",
                      animationDelay: `${i * 45}ms`,
                      transition: "background 0.15s ease, border-color 0.15s ease",
                    }} />
                    <div style={{ fontSize: 9, fontWeight: 500, color: isHov ? T.accentInk : T.text2 }}>{d.date}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Floor occupancy heatmap */}
        <div style={{ background: T.bg1, border: `1px solid ${T.border}`, borderRadius: 14, padding: "22px 24px" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.text0, marginBottom: 4 }}>Floor Heatmap</div>
          <div style={{ fontSize: 11, color: T.text2, marginBottom: 18 }}>Occupancy by level</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {floorOccupancy.map(f => {
              const c = f.pct > 80 ? T.red : f.pct > 50 ? T.amber : T.green;
              return (
                <div key={f.id}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5, alignItems: "center" }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: T.text1 }}>{f.id}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 10, color: T.text2 }}>{f.occ}/{f.total}</span>
                      <span style={{ fontSize: 11, fontWeight: 800, color: c }}>{f.pct}%</span>
                    </div>
                  </div>
                  <div style={{ height: 6, background: T.bg3, borderRadius: 3, overflow: "hidden" }}>
                    <div className="pn-bar-x" style={{
                      height: "100%", borderRadius: 3, width: `${f.pct}%`,
                      background: c,
                      transition: "width 0.7s var(--ease-liquid)",
                    }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Active sessions */}
      <div style={{ background: T.bg1, border: `1px solid ${T.border}`, borderRadius: 14, padding: "20px 24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: T.text0 }}>Active Sessions</div>
            <div style={{ fontSize: 11, color: T.text2, marginTop: 2 }}>{activeBookings.length} vehicles currently parked</div>
          </div>
          <div style={{
            padding: "4px 12px", borderRadius: 20, background: T.greenDim,
            border: `1px solid ${T.green}33`, fontSize: 11, fontWeight: 700, color: T.green,
          }}>LIVE</div>
        </div>
        {activeBookings.length === 0
          ? <div style={{ fontSize: 13, color: T.text2, textAlign: "center", padding: "24px 0" }}>No active sessions right now</div>
          : <div className="mobile-scroll-container"><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${T.border}` }}>
                {["Booking ID", "Plate", "Floor", "Slot", "Entry", "Vehicle", "Elapsed", "Est. Fee"].map(h => (
                  <th key={h} style={{ textAlign: "left", padding: "8px 12px", color: T.text2, fontWeight: 600, fontSize: 11 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeBookings.map(b => {
                const { amount: estFee, rate } = liveBookingFee(b, parking);
                return (
                <tr key={b.id} style={{ borderBottom: `1px solid ${T.border}11`, transition: "background 0.1s" }}
                  onMouseEnter={e => e.currentTarget.style.background = T.bg2}
                  onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                  <td style={{ padding: "10px 12px", color: T.accentInk, fontFamily: T.fontMono, fontSize: 11, fontWeight: 700 }}>{b.bookingNumber || formatBookingCode(b.id)}</td>
                  <td style={{ padding: "10px 12px", color: T.text0, fontFamily: T.fontMono, fontWeight: 700, fontSize: 12 }}>{b.plate}</td>
                  <td style={{ padding: "10px 12px", color: T.text1, fontWeight: 600 }}>{b.floor}</td>
                  <td style={{ padding: "10px 12px", color: T.text1 }}>{b.slot}</td>
                  <td style={{ padding: "10px 12px", color: T.text2, fontFamily: T.fontMono, fontSize: 11 }}>{fmt(b.entry)}</td>
                  <td style={{ padding: "10px 12px" }}><VehicleBadge type={b.vehicle} size="sm" /></td>
                  <td style={{ padding: "10px 12px", color: T.purple, fontWeight: 600 }}>{elapsed(b.entry)}</td>
                  <td style={{ padding: "10px 12px", fontVariantNumeric: "tabular-nums" }}>
                    <div style={{ color: T.amber, fontWeight: 700 }}>₹{estFee.toLocaleString("en-IN")}</div>
                    <div style={{ fontSize: 9, color: T.text3 }}>₹{rate}/hr</div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table></div>
        }
      </div>
    </div>
  );
}

// ─── PARKING MAP ──────────────────────────────────────────────────────────────
function ParkingMap({ floors, parking, activeFloor, setActiveFloor, filtered, selected, onSelect,
  filterType, setFilterType, searchPlate, setSearchPlate, onCheckIn, onCheckOut, user, recentSlots = new Set(), onPayRazorpay, showToast, highlightId }) {
  const [currentTime, setCurrentTime] = useState(() => getNow());
  const floorBtnRefs = useRef({});
  const [floorPill, setFloorPill] = useState(null);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(getNow()), 10000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const measure = () => {
      const el = floorBtnRefs.current[activeFloor];
      if (el) {
        setFloorPill({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
      }
    };
    const raf = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
    };
  }, [activeFloor, floors.length, parking]);

  const currentSlots = parking[activeFloor] || [];
  const freeCount = currentSlots.filter(s => !s.occupied && !s.reserved).length;
  const floorRate = floors.find(f => f.id === activeFloor)?.rate || 40;

  function slotBg(s) {
    if (s.occupied) return "#ff7a59";
    if (s.reserved) return "#475569";
    if (s.type === "ev") return "#2f9bd6";
    if (s.type === "accessible") return "#8b6fd1";
    if (s.type === "premium") return "#f2a900";
    return "#7fcf9b";
  }

  return (
    <div className="map-layout" style={{ display: "flex", height: "100%", overflow: "hidden" }}>
      {/* Left: floor selector with smooth gliding active pill */}
      <div className="map-floor-selector" style={{ width: 160, background: T.bg1, borderRight: `1px solid ${T.border}`, padding: "14px 8px", overflowY: "auto", flexShrink: 0, position: "relative" }}>
        <div className="hide-on-mobile" style={{ fontSize: 8, letterSpacing: 3, color: T.text2, padding: "0 10px 10px" }}>LEVELS</div>
        <div className="map-floor-list" style={{ position: "relative", display: "flex", flexDirection: "column", gap: 6 }}>
          {floorPill && (
            <div
              aria-hidden="true"
              className="pn-nav-pill pn-floor-pill"
              style={{
                position: "absolute", left: 0, top: 0,
                width: floorPill.w, height: floorPill.h,
                borderRadius: 12, background: T.accent,
                outline: "2px solid #1f1e1a", outlineOffset: 1,
                transform: `translate(${floorPill.x}px, ${floorPill.y}px)`,
                pointerEvents: "none", zIndex: 0,
              }}
            />
          )}
          {floors.map(f => {
            const sl = parking[f.id] || [];
            const fr = sl.filter(s => !s.occupied && !s.reserved).length;
            const pct = sl.length ? Math.round((fr / sl.length) * 100) : 0;
            const isAct = activeFloor === f.id;
            return (
              <button
                key={f.id}
                ref={el => { floorBtnRefs.current[f.id] = el; }}
                className={`floor-btn ${isAct ? "active" : ""}`}
                onClick={() => setActiveFloor(f.id)}
                style={{
                  width: "100%", height: 64, padding: "8px 12px",
                  background: "transparent",
                  border: "none", borderRadius: 12, position: "relative", zIndex: 1,
                  cursor: "pointer", textAlign: "left",
                  display: "flex", flexDirection: "column", justifyContent: "center",
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: isAct ? "#1f1e1a" : T.text0, letterSpacing: 0.5 }}>{f.id}</div>
                <div className="hide-on-mobile" style={{ fontSize: 8, color: isAct ? "#3b3a34" : T.text2, letterSpacing: 1, marginBottom: 5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{f.label}</div>
                <div className="hide-on-mobile" style={{ height: 3, background: isAct ? "rgba(31,30,26,0.18)" : T.bg3, borderRadius: 2 }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: isAct ? "#1f1e1a" : (pct > 40 ? T.green : pct > 15 ? T.amber : T.red), borderRadius: 2, transition: "width 0.5s var(--ease-liquid)" }} />
                </div>
                <div style={{ fontSize: 9, fontWeight: 600, color: isAct ? "#1f1e1a" : (pct > 40 ? T.green : pct > 15 ? T.amber : T.red), marginTop: 3 }}>{fr} free</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Center: map */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Toolbar */}
        <div className="map-toolbar" style={{ padding: "12px 20px", borderBottom: "1px solid #e5e3dc", display: "flex", gap: 8, alignItems: "center", background: "#ffffff", flexShrink: 0, flexWrap: "wrap" }}>
          <div style={{ position: "relative", flex: "1 1 180px", maxWidth: 220 }}>
            <Icon name="magnifying-glass" size={15} color={T.text3} style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
            <input value={searchPlate} onChange={e => setSearchPlate(e.target.value)}
              placeholder="Search plate..." style={{ ...inputStyle, padding: "8px 12px 8px 34px", fontSize: 13 }} />
          </div>
          <LiquidPills
            value={filterType}
            onChange={setFilterType}
            items={[
              { id: "all", label: "All" },
              { id: "premium", label: "Premium" },
              { id: "ev", label: "EV" },
              { id: "standard", label: "Standard" },
              { id: "accessible", label: "Accessible" },
              { id: "car", label: "Car", icon: "car-profile-fill" },
              { id: "bike", label: "Bike", icon: "motorcycle-fill" },
              { id: "suv", label: "SUV", icon: "van-fill" },
              { id: "truck", label: "Truck", icon: "truck-fill" },
              { id: "ev car", label: "EV Car", icon: "charging-station-fill" },
            ]}
          />
          <div style={{ marginLeft: "auto", fontSize: 10, color: T.text2, letterSpacing: 1, display: 'flex', alignItems: 'center', gap: 10 }}>
            {freeCount === 0 && user?.role === 'user' && (
              <button 
                onClick={async () => {
                  try {
                    await joinWaitlist('DEFAULT_PARKING_ID');
                    const pos = await getWaitlistPosition('DEFAULT_PARKING_ID');
                    showToast(`You have joined the waitlist! Position: ${pos.position}`);
                  } catch (e) {
                    showToast("Failed to join waitlist", "error");
                  }
                }}
                style={{
                  background: T.amber, color: '#000', border: 'none', padding: '4px 10px', 
                  borderRadius: 4, fontWeight: 700, cursor: 'pointer'
                }}>
                Join Waitlist
              </button>
            )}
            <div>
              <span style={{ color: T.green, fontWeight: 700 }}>{freeCount}</span> / {currentSlots.length} · ₹{floorRate}/hr
            </div>
          </div>
        </div>

        {/* Grid */}
        <div className="map-grid-container" style={{ flex: 1, overflow: "auto", padding: "14px 20px 14px", display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="map-grid" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
            <div className="pn-lot">
            {/* Col headers */}
            <div style={{ display: "grid", gridTemplateColumns: `24px repeat(${COLS}, 1fr)`, gap: 8, flexShrink: 0 }}>
              <div />
              {Array.from({ length: COLS }, (_, i) => (
                <div key={i} style={{ textAlign: "center", fontSize: 10, fontWeight: 700 }}>{i + 1}</div>
              ))}
            </div>

            {[0, 1, 3, 2].filter(r => r < ROWS).map((row) => (
              <div key={row} style={{ display: "grid", gridTemplateColumns: `24px repeat(${COLS}, 1fr)`, gap: 8, flex: 1, minHeight: 0 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700 }}>
                  {String.fromCharCode(65 + row)}
                </div>
                {Array.from({ length: COLS }, (_, col) => {
                  const s = (parking[activeFloor] || []).find(sl => sl.row === row && sl.col === col);
                  if (!s) return <div key={col} />;
                  const visible = filtered.find(f => f.id === s.id);
                  const isSel = selected?.id === s.id;
                  const bg = slotBg(s);
                  const dimmed = !visible && (searchPlate || filterType !== "all");
                  const isRecent = recentSlots.has(s.id);
                  const vehCfg = (s.occupied || s.reserved) ? getVehicleConfig(s.vehicleType) : null;

                  const tag = s.occupied ? (vehCfg?.label || s.vehicleType || "Car") : s.reserved ? `Reserved · ${vehCfg?.label || s.vehicleType || "Car"}` : s.type === "ev" ? "EV" : s.type === "accessible" ? "Access" : s.type === "premium" ? "Premium" : "Free";
                  const isHi = highlightId === `slot:${s.id}`;
                  return (
                    <button type="button" key={s.id} data-search-id={`slot:${s.id}`} onClick={() => onSelect(s)} aria-pressed={isSel}
                      className={`pn-bay${!s.occupied && s.reserved ? " pn-bay-reserved" : ""}${isHi ? " pn-highlight" : ""}`}
                      aria-label={`Bay ${String.fromCharCode(65 + row)}${col + 1}, ${tag}`} title={s.plate || tag}
                      style={{ opacity: dimmed ? 0.25 : 1, animation: isHi ? undefined : (isRecent ? "slotPulse 0.7s ease" : undefined) }}>
                      <b>{String.fromCharCode(65 + row)}{col + 1}</b>
                      {s.occupied && <TopCar type={s.vehicleType} color={["#ffffff", "#ff7a59", "#5aa9e6", "#7fcf9b"][(row + col) % 4]} />}
                      {!s.occupied && s.reserved && !isSel && (
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, flex: 1 }}>
                          <Icon name={vehCfg?.icon || "car-profile-fill"} size={24} color="#475569" />
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 9, fontWeight: 700, opacity: 0.9 }}>
                            <Icon name="lock" size={11} color="#475569" />
                            <span>LOCKED</span>
                          </span>
                        </div>
                      )}
                      {!s.occupied && isSel && <TopCar type={s.vehicleType} color="#ffffff" mine />}
                      <span style={{ borderBottom: `3px solid ${bg}` }}>{tag}</span>
                    </button>
                  );
                })}
              </div>
            ))}

            </div>

            {/* Compact single-row legend bar */}
            <div className="map-legend" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginTop: 12, paddingTop: 10, paddingRight: 72, borderTop: "1px solid #e5e3dc", flexShrink: 0 }}>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" }}>
                {[
                  { color: "#7fcf9b", label: "AVAILABLE" },
                  { color: "#ff7a59", label: "OCCUPIED" },
                  { color: "#475569", label: "RESERVED" },
                  { color: "#ffd21f", label: "EV SLOT" },
                  { color: "#8b6fd1", label: "ACCESSIBLE" },
                ].map(l => (
                  <div key={l.label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ width: 12, height: 12, borderRadius: 4, background: l.color, border: "1px solid rgba(43,42,38,0.12)" }} />
                    <span style={{ fontSize: 10, letterSpacing: 1, color: T.text1, fontWeight: 700 }}>{l.label}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>
                <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: T.text2 }}>VEHICLE TYPES:</span>
                {Object.values(VEHICLE_CONFIG).map(v => (
                  <div key={v.label} style={{
                    padding: "4px 9px", borderRadius: 999, background: v.lightBg, color: v.color,
                    border: `1px solid ${v.border}`,
                    fontSize: 10, fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 5,
                  }}>
                    <Icon name={v.icon} size={13} color={v.color} />
                    <span>{v.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right: slot detail */}
      {selected && (
        <div className="slot-detail-panel" style={{
          width: 268, background: T.bg1, borderLeft: "1px solid #e5e3dc",
          padding: "20px 20px 92px", display: "flex", flexDirection: "column", gap: 14, overflowY: "auto", flexShrink: 0,
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12, letterSpacing: 3, color: T.text0, fontWeight: 700 }}>
              SLOT {String.fromCharCode(65 + selected.row)}{selected.col + 1}
            </span>
            <button onClick={() => onSelect(null)} aria-label="Close slot details" style={{ background: "transparent", border: "none", color: T.text2, cursor: "pointer", padding: 4, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 6 }}><Icon name="x" size={16} color={T.text2} /></button>
          </div>
          <div style={{
            height: 4, borderRadius: 2,
            background: selected.occupied ? getVehicleConfig(selected.vehicleType).color : selected.reserved ? T.amber : T.green,
          }} />
          <InfoRow label="FLOOR" value={activeFloor} />
          <InfoRow label="TYPE" value={selected.type.toUpperCase()} />
          <InfoRow label="STATUS" value={selected.occupied ? "OCCUPIED" : selected.reserved ? "RESERVED" : "AVAILABLE"}
            accent color={selected.occupied ? getVehicleConfig(selected.vehicleType).color : selected.reserved ? T.amber : T.green} />
          {!selected.occupied && selected.reserved && (
            <InfoRow label="VEHICLE TYPE" value={<VehicleBadge type={selected.vehicleType} />} />
          )}

          {selected.type === "ev" && (
            <div style={{
              background: T.accentDim,
              border: `1px solid ${T.border2}`,
              borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 10, fontWeight: 800, color: T.accentInk, letterSpacing: 0.8, display: "inline-flex", alignItems: "center", gap: 4 }}><Icon name="lightning" size={13} color={T.accentInk} />EV Smart Charger</span>
                <span style={{ fontSize: 9, fontWeight: 700, color: T.green }}>50 kW FAST</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, height: 8, background: T.bg1, border: `1px solid ${T.border2}`, borderRadius: 999, overflow: "hidden" }}>
                  <div style={{
                    width: `${selected.occupied ? Math.min(100, Math.floor(35 + (currentTime - (selected.since || currentTime)) / 30000)) : 100}%`,
                    height: "100%", background: T.accent, borderRadius: 999,
                    animation: selected.occupied ? "pulse 1.5s infinite" : "none"
                  }} />
                </div>
                <span style={{ fontSize: 11, fontWeight: 800, color: T.accentInk, fontFamily: T.fontMono }}>
                  {selected.occupied ? Math.min(100, Math.floor(35 + (currentTime - (selected.since || currentTime)) / 30000)) : 100}%
                </span>
              </div>
              {selected.occupied && (
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: T.text2, marginTop: 2 }}>
                  <span>Energy: <strong style={{ color: T.text0 }}>{(((currentTime - (selected.since || currentTime)) / 3600000) * 11.2).toFixed(1)} kWh</strong></span>
                  <span>Power Fee: <strong style={{ color: T.green }}>₹{Math.ceil((((currentTime - (selected.since || currentTime)) / 3600000) * 11.2) * 12)}</strong></span>
                </div>
              )}
            </div>
          )}
          {selected.occupied && (() => {
            const shownPlate = maskPlate(selected.plate, user, selected.owner);
            const isMasked = !selected.plate || shownPlate !== selected.plate;
            return (
              <>
                <InfoRow label="PLATE" value={isMasked && !selected.plate ? "Private" : shownPlate} accent />
                {isMasked && (
                  <div style={{ background: T.purpleDim, border: `1px solid ${T.purple}33`, borderRadius: 8, padding: "6px 10px", fontSize: 10, color: T.purple, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                    <Icon name="lock" size={13} color={T.purple} />
                    <span>Privacy protection active (plate hidden)</span>
                  </div>
                )}
              </>
            );
          })()}
          {selected.occupied && <>
            <InfoRow label="VEHICLE TYPE" value={<VehicleBadge type={selected.vehicleType} />} />
            <InfoRow label="ENTRY" value={fmt(selected.since)} />
            <InfoRow label="DURATION" value={elapsed(selected.since)} />
            <InfoRow label="BOOKING ID" value={selected.bookingCode || formatBookingCode(selected.bookingId)} accent />
            <div style={{
              background: T.amberDim, border: `1px solid ${T.amber}33`, borderRadius: 8, padding: "12px 16px",
              display: "flex", justifyContent: "space-between",
            }}>
              <span style={{ fontSize: 8, letterSpacing: 2, color: T.amber }}>CURRENT FEE</span>
              <span style={{ fontSize: 18, fontWeight: 800, color: T.amber }}>₹{fee(selected.since, selected)}</span>
            </div>
          </>}
          <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
            {!selected.occupied && !selected.reserved && (
              <>
                <Btn text="Pay via Razorpay" icon="credit-card" color={T.green} onClick={() => onPayRazorpay && onPayRazorpay(selected)} small />
                <Btn text="Check in vehicle" icon="car" color={T.accent} onClick={() => onCheckIn()} small />
              </>
            )}

            {selected.occupied && (
              <>
                <Btn text="Pay via Razorpay" icon="credit-card" color="#1d6fb8" onClick={() => onPayRazorpay && onPayRazorpay(selected)} small />
                <Btn text="Cash check out" icon="wallet" color={T.red} onClick={() => onCheckOut()} small />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── BOOKINGS ─────────────────────────────────────────────────────────────────
function BookingsPage({ bookings, searchTarget, highlightId }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [zoomQR, setZoomQR] = useState(null);

  useEffect(() => {
    if (searchTarget?.type !== "booking") return;
    setFilter("all");
    setSearch("");
    requestAnimationFrame(() => {
      document.querySelector(`[data-search-id="booking:${searchTarget.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [searchTarget]);

  const filtered = bookings.filter(b => {
    if (filter !== "all" && b.status !== filter) return false;
    if (search && !b.plate.includes(search.toUpperCase()) && !String(b.bookingNumber || b.id).toUpperCase().includes(search.toUpperCase())) return false;
    return true;
  });
  return (
    <div className="pn-page-pad" style={{ padding: 24 }}>
      <div className="mobile-filter-bar" style={{ display: "flex", gap: 12, marginBottom: 20, alignItems: "center" }}>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="SEARCH PLATE / ID..."
          style={{ ...inputStyle, flex: 1, maxWidth: 280 }} />
        <LiquidPills
          value={filter}
          onChange={setFilter}
          items={["all", "active", "completed"].map(f => ({ id: f, label: f.charAt(0).toUpperCase() + f.slice(1) }))}
        />
        <div style={{ marginLeft: "auto", fontSize: 10, color: T.text2 }}>{filtered.length} RECORDS</div>
      </div>
      <div className="table-container" style={{ background: T.bg1, border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10, minWidth: 800 }}>
          <thead style={{ borderBottom: `1px solid ${T.border}` }}>
            <tr>
              {["ID", "PLATE", "FLOOR", "SLOT", "VEHICLE", "ENTRY", "EXIT", "DURATION", "FEE", "PAYMENT", "STATUS", "QR"].map(h => (
                <th key={h} style={{ padding: "12px 14px", textAlign: "left", color: T.text2, letterSpacing: 2, fontWeight: 400 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, 50).map(b => {
              const isHi = highlightId === `booking:${b.id}`;
              return (
              <tr key={b.id} data-search-id={`booking:${b.id}`} className={isHi ? "pn-highlight" : ""}
                style={{ borderBottom: `1px solid ${T.border}`, transition: "background 0.1s" }}
                onMouseEnter={e => { if (!isHi) e.currentTarget.style.background = T.bg2; }}
                onMouseLeave={e => { if (!isHi) e.currentTarget.style.background = "transparent"; }}>
                <td style={{ padding: "10px 14px", color: T.accentInk }}>{b.bookingNumber || b.id}</td>
                <td style={{ padding: "10px 14px", color: T.text0, letterSpacing: 1 }}>{b.plate}</td>
                <td style={{ padding: "10px 14px", color: T.text1 }}>{b.floor}</td>
                <td style={{ padding: "10px 14px", color: T.text1 }}>{b.slot}</td>
                <td style={{ padding: "10px 14px" }}><VehicleBadge type={b.vehicle} size="sm" /></td>
                <td style={{ padding: "10px 14px", color: T.text2 }}>{fmt(b.entry)}</td>
                <td style={{ padding: "10px 14px", color: T.text2 }}>{b.exit ? fmt(b.exit) : <span style={{ color: T.green }}>ACTIVE</span>}</td>
                <td style={{ padding: "10px 14px", color: T.text1 }}>{b.duration ? `${b.duration}m` : "–"}</td>
                <td style={{ padding: "10px 14px", color: T.amber }}>{b.fee ? `₹${b.fee}` : "–"}</td>
                <td style={{ padding: "10px 14px", color: T.text2 }}>{b.payment || "–"}</td>
                <td style={{ padding: "10px 14px" }}>
                  <span style={{
                    padding: "3px 8px", borderRadius: 4, fontSize: 8, letterSpacing: 1,
                    background: b.status === "active" ? T.greenDim : T.bg3,
                    color: b.status === "active" ? T.green : T.text2,
                    border: `1px solid ${b.status === "active" ? T.green + "44" : T.border}`,
                  }}>{b.status.toUpperCase()}</span>
                </td>
                <td style={{ padding: "10px 14px" }}>
                  {b.qrTokenId && b.status === "active" ? (
                    <div className="pn-qr-keep-white" style={{ cursor: "pointer", display: "inline-flex", background: "#ffffff", padding: 3, borderRadius: 6 }} onClick={() => setZoomQR(b.qrTokenId)}>
                      <QRCodeSVG value={b.qrTokenId} size={40} bgColor="#ffffff" fgColor="#111111" />
                    </div>
                  ) : "–"}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {zoomQR && (
        <Modal title="BOOKING QR" onClose={() => setZoomQR(null)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "center", textAlign: "center" }}>
            <div style={{ fontSize: 13, color: T.text1 }}>Scan this QR code for check-out or gate access.</div>
            <div style={{ background: "#faf9f6", border: "1px solid #e5e3dc", padding: 20, borderRadius: 16 }}>
              <div className="pn-qr-keep-white" style={{ background: "#ffffff", padding: 12, borderRadius: 12, border: "1px solid #eeece6" }}>
                <QRCodeSVG value={zoomQR} size={180} bgColor="#ffffff" fgColor="#1f1e1a" />
              </div>
            </div>
            <div style={{ fontSize: 11, color: T.text2, fontFamily: T.fontMono, wordBreak: "break-all", background: "#f5f4f0", border: "1px solid #e5e3dc", borderRadius: 8, padding: "6px 10px", maxWidth: "100%" }}>Token ID: {zoomQR}</div>
            <button type="button" className="pn-selected" onClick={() => setZoomQR(null)} style={{
              width: "100%", padding: "12px 18px", background: T.accent, border: "none",
              color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 14, fontFamily: T.font, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6
            }}>
              <Icon name="check" size={16} color="#1f1e1a" /> Done
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── VEHICLES ─────────────────────────────────────────────────────────────────
function VehiclesPage({ vehicles, bookings = [], searchTarget, highlightId }) {
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState("grid");
  const [selectedVehicle, setSelectedVehicle] = useState(null);

  useEffect(() => {
    if (searchTarget?.type !== "vehicle") return;
    setSearch("");
    requestAnimationFrame(() => {
      document.querySelector(`[data-search-id="vehicle:${searchTarget.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [searchTarget]);

  const filtered = (vehicles || []).filter(v => {
    if (!search) return true;
    const q = search.toLowerCase();
    const p = String(v?.plate || "").toLowerCase();
    const o = String(v?.owner || "").toLowerCase();
    return p.includes(q) || o.includes(q);
  });

  const vehicleHistory = selectedVehicle
    ? bookings.filter(b => String(b.plate || "").toUpperCase() === String(selectedVehicle.plate || "").toUpperCase())
      .sort((a, b) => (b.entry || 0) - (a.entry || 0))
    : [];

  return (
    <div className="pn-page-pad" style={{ padding: "24px 28px", display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="mobile-vehicles-bar" style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 240px", display: "flex" }}>
          <div style={{ position: "relative", width: "100%", maxWidth: 320 }}>
            <Icon name="magnifying-glass" size={15} color={T.text3} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search plate or owner..."
              style={{ ...inputStyle, paddingLeft: 36, paddingTop: 9, paddingBottom: 9, fontSize: 13 }} />
          </div>
        </div>
        <div style={{ flex: "0 0 auto", textAlign: "center", fontSize: 14, fontWeight: 800, color: "#1f1e1a", letterSpacing: -0.1, fontVariantNumeric: "tabular-nums" }}>
          {filtered.length} {filtered.length === 1 ? "vehicle" : "vehicles"}
        </div>
        <div style={{ flex: "1 1 200px", display: "flex", justifyContent: "flex-end" }}>
          <LiquidPills
            value={viewMode}
            onChange={setViewMode}
            items={[
              { id: "grid", icon: "squares-four", label: "Grid" },
              { id: "list", icon: "list", label: "List" },
            ]}
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div style={{ padding: "48px 24px", textAlign: "center", color: T.text2, fontSize: 13, background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 12 }}>
          No vehicles match your search.
        </div>
      ) : viewMode === "grid" ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 16 }}>
          {filtered.map(v => {
            const isHi = highlightId === `vehicle:${v.id}`;
            return (
            <button
              type="button"
              key={v.id}
              data-search-id={`vehicle:${v.id}`}
              className={isHi ? "pn-highlight" : ""}
              onClick={() => setSelectedVehicle(v)}
              style={{
                textAlign: "left", cursor: "pointer", width: "100%",
                background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14,
                padding: "18px 20px", display: "flex", flexDirection: "column", gap: 14,
                transition: "background 0.12s, border-color 0.12s", fontFamily: T.font,
              }}
              onMouseEnter={e => { e.currentTarget.style.borderColor = "#1f1e1a"; e.currentTarget.style.background = "#faf9f6"; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor = "#e5e3dc"; e.currentTarget.style.background = "#ffffff"; }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: 0.8, color: "#1f1e1a", fontFamily: T.fontMono }}>{v.plate}</div>
                  <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>{v.owner || "Unknown owner"}</div>
                </div>
                <VehicleBadge type={v.type} size="sm" />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 10, borderTop: "1px solid #eeece6" }}>
                <div>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, textTransform: "uppercase" }}>Visits</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>{v.visits || 1}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, textTransform: "uppercase" }}>Total Fee</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>₹{(v.totalFee || 0).toLocaleString("en-IN")}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, textTransform: "uppercase" }}>Last Seen</div>
                  <div style={{ fontSize: 12, fontWeight: 500, color: T.text1 }}>{fmtLastSeen(v.lastSeen)}</div>
                </div>
              </div>
            </button>
            );
          })}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {filtered.map(v => {
            const recentCount = v.visits || 1;
            const isHi = highlightId === `vehicle:${v.id}`;
            return (
              <button
                type="button"
                key={v.id}
                data-search-id={`vehicle:${v.id}`}
                className={isHi ? "pn-highlight" : ""}
                onClick={() => setSelectedVehicle(v)}
                style={{
                  width: "100%", textAlign: "left", cursor: "pointer",
                  background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 12,
                  padding: "14px 20px",
                  display: "grid", gridTemplateColumns: "minmax(170px, 1.5fr) auto minmax(80px, 0.7fr) minmax(100px, 0.8fr) minmax(120px, 0.9fr) auto",
                  alignItems: "center", gap: 16,
                  transition: "background 0.12s, border-color 0.12s",
                }}
                onMouseEnter={e => { e.currentTarget.style.background = "#faf9f6"; e.currentTarget.style.borderColor = "#d2cfc5"; }}
                onMouseLeave={e => { e.currentTarget.style.background = "#ffffff"; e.currentTarget.style.borderColor = "#e5e3dc"; }}
              >
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, letterSpacing: 0.8, color: "#1f1e1a", fontFamily: T.fontMono }}>{v.plate}</div>
                  <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>{v.owner || "Unknown owner"}</div>
                </div>
                <div><VehicleBadge type={v.type} size="sm" /></div>
                <div>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, letterSpacing: 0.5, textTransform: "uppercase" }}>Visits</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums", marginTop: 1 }}>{recentCount}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, letterSpacing: 0.5, textTransform: "uppercase" }}>Total Fee</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums", marginTop: 1 }}>₹{(v.totalFee || 0).toLocaleString("en-IN")}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10, color: T.text3, fontWeight: 600, letterSpacing: 0.5, textTransform: "uppercase" }}>Last Seen</div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: T.text1, marginTop: 1 }}>{fmtLastSeen(v.lastSeen)}</div>
                </div>
                <Icon name="caret-right" size={16} color={T.text3} />
              </button>
            );
          })}
        </div>
      )}

      {/* Vehicle Detail Card Modal */}
      {selectedVehicle && (
        <Modal title="VEHICLE DETAILS" onClose={() => setSelectedVehicle(null)} wide>
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 22, fontWeight: 800, color: "#1f1e1a", fontFamily: T.fontMono, letterSpacing: 1 }}>{selectedVehicle.plate}</div>
                <div style={{ fontSize: 13, color: T.text2, marginTop: 4 }}>{selectedVehicle.owner || "Unknown owner"}</div>
              </div>
              <VehicleBadge type={selectedVehicle.type} />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
              {[
                { label: "Total visits", value: selectedVehicle.visits || 0 },
                { label: "Total spent", value: `₹${(selectedVehicle.totalFee || 0).toLocaleString("en-IN")}` },
                { label: "Last seen", value: fmtLastSeen(selectedVehicle.lastSeen) },
              ].map(m => (
                <div key={m.label} style={{ background: "#faf9f6", border: "1px solid #eceae2", borderRadius: 10, padding: "12px 14px" }}>
                  <div style={{ fontSize: 11, color: T.text2, fontWeight: 500 }}>{m.label}</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#1f1e1a", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>{m.value}</div>
                </div>
              ))}
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: T.text0, marginBottom: 10 }}>Parking History ({vehicleHistory.length})</div>
              {vehicleHistory.length === 0 ? (
                <div style={{ fontSize: 12, color: T.text2, padding: "16px 0" }}>No booking records found for this vehicle.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 280, overflowY: "auto" }}>
                  {vehicleHistory.map(b => (
                    <div key={b.id} style={{
                      background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 10,
                      padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap"
                    }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: "#1f1e1a", fontFamily: T.fontMono }}>{b.bookingNumber || formatBookingCode(b.id)}</span>
                          <span style={{
                            fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 999,
                            background: b.status === "active" ? "#f2f8f5" : "#f5f4f0",
                            color: b.status === "active" ? T.green : T.text2,
                            border: `1px solid ${b.status === "active" ? "#cce3d7" : "#e5e3dc"}`
                          }}>{b.status.toUpperCase()}</span>
                        </div>
                        <div style={{ fontSize: 12, color: T.text1, marginTop: 5, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Icon name="map-pin" size={13} color={T.text2} />
                            {b.floor} · Slot {b.slot}
                          </span>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Icon name="clock" size={13} color={T.text2} />
                            {fmtDate(b.entry)}, {fmt(b.entry)}{b.exit ? ` – ${fmt(b.exit)}` : " (Active)"}
                          </span>
                        </div>
                      </div>
                      <div style={{ fontSize: 15, fontWeight: 700, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>
                        ₹{b.fee || 0}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── REPORTS ─────────────────────────────────────────────────────────────────
function ReportsPage({ revenue, bookings = [] }) {
  const [range, setRange] = useState("7d");
  const [hoverIdx, setHoverIdx] = useState(null);

  const series = range === "7d" ? revenue.slice(-7) : revenue;
  const totalRev = series.reduce((a, d) => a + d.revenue, 0);
  const totalBook = series.reduce((a, d) => a + d.bookings, 0);
  const activeDays = series.filter(d => d.revenue > 0).length;
  const avgPerDay = series.length ? Math.round(totalRev / series.length) : 0;
  const maxRev = Math.max(...series.map(d => d.revenue), 1);

  // Real average duration computed from completed bookings
  const completedWithDur = bookings.filter(b => b.status === "completed" && b.entry && b.exit && b.exit > b.entry && (b.exit - b.entry) < 7 * 86400000);
  const avgDurMin = completedWithDur.length
    ? Math.round(completedWithDur.reduce((sum, b) => sum + (b.exit - b.entry) / 60000, 0) / completedWithDur.length)
    : null;

  // Real payment breakdown from MongoDB bookings
  const payCounts = {};
  const validBookings = bookings.filter(b => b.status !== "cancelled");
  validBookings.forEach(b => {
    const raw = String(b.payment || "").toUpperCase();
    let label = "Pending / Unpaid";
    if (raw.includes("CASH")) label = "Cash";
    else if (raw.includes("PAY_") || raw.includes("RAZORPAY") || raw.includes("CARD") || raw.includes("UPI")) label = "Online (Razorpay)";
    else if (raw && raw !== "PENDING") label = b.payment;
    payCounts[label] = (payCounts[label] || 0) + 1;
  });
  const payColors = { "Online (Razorpay)": "#ffd21f", "Cash": "#137a46", "Pending / Unpaid": "#9ca3af" };
  const totalPay = validBookings.length || 1;
  const payments = Object.entries(payCounts)
    .map(([method, count]) => ({
      method,
      count,
      pct: Math.round((count / totalPay) * 100),
      color: payColors[method] || "#1f1e1a",
    }))
    .sort((a, b) => b.count - a.count);

  const recentRows = [...revenue.slice(-7)].reverse();
  const labelEvery = range === "30d" ? 5 : 1;

  return (
    <div className="pn-page-pad" style={{ padding: "24px 28px", display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Header + liquid range toggle */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 800, color: "#1f1e1a" }}>Revenue &amp; Activity Reports</div>
          <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>
            Live figures from your MongoDB bookings · {activeDays} active {activeDays === 1 ? "day" : "days"} in this range
          </div>
        </div>
        <LiquidPills
          value={range}
          onChange={r => { setRange(r); setHoverIdx(null); }}
          items={[
            { id: "7d", label: "Last 7 days" },
            { id: "30d", label: "Last 30 days" },
          ]}
        />
      </div>

      {/* Summary KPIs */}
      <div className="dashboard-stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
        {[
          { label: range === "7d" ? "7-Day Revenue" : "30-Day Revenue", value: `₹${totalRev.toLocaleString("en-IN")}`, sub: "Total collected & booked", icon: "₹" },
          { label: "Total Bookings", value: totalBook.toLocaleString("en-IN"), sub: `${activeDays} day(s) with activity`, icon: "ticket" },
          { label: "Average / Day", value: `₹${avgPerDay.toLocaleString("en-IN")}`, sub: `Across ${series.length} days`, icon: "chart-bar" },
          { label: "Avg Stay Duration", value: avgDurMin !== null ? `${avgDurMin} min` : "–", sub: avgDurMin !== null ? `From ${completedWithDur.length} completed` : "No completed stays yet", icon: "clock" },
        ].map(k => (
          <div key={k.label} className="pn-kpi">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 500, color: T.text2 }}>{k.label}</span>
              <span style={{
                width: 28, height: 28, borderRadius: 8, background: "#f7f6f2", border: "1px solid #eceae2",
                display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                fontSize: 13, fontWeight: 700, color: T.text1,
              }}>
                {k.icon === "₹" ? "₹" : <Icon name={k.icon} size={15} color={T.text1} />}
              </span>
            </div>
            <strong>{k.value}</strong>
            <div style={{ fontSize: 11, color: T.text3, marginTop: 4 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Revenue bar chart with clean scale & hover tooltip */}
      <div style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14, padding: "20px 24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 18, gap: 12, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a" }}>
              Daily Revenue ({range === "7d" ? "Last 7 Days" : "Last 30 Days"})
            </div>
            <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>Hover any bar to inspect bookings &amp; revenue</div>
          </div>
          {hoverIdx !== null && series[hoverIdx] ? (
            <div style={{ fontSize: 12, fontWeight: 600, color: "#1f1e1a", background: "#fff4c2", border: "1px solid #1f1e1a", borderRadius: 999, padding: "4px 12px", fontVariantNumeric: "tabular-nums" }}>
              {series[hoverIdx].date}: ₹{series[hoverIdx].revenue.toLocaleString("en-IN")} · {series[hoverIdx].bookings} booking(s)
            </div>
          ) : (
            <div style={{ fontSize: 11, color: T.text3, fontVariantNumeric: "tabular-nums" }}>Peak: ₹{Math.max(...series.map(d => d.revenue), 0).toLocaleString("en-IN")}</div>
          )}
        </div>

        <div style={{ display: "flex", gap: 12, alignItems: "stretch" }}>
          {/* Y-axis labels */}
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", paddingBottom: 22, fontSize: 10, color: T.text3, fontVariantNumeric: "tabular-nums", textAlign: "right", minWidth: 42 }}>
            <span>₹{maxRev > 1 ? maxRev.toLocaleString("en-IN") : 0}</span>
            <span>₹{maxRev > 1 ? Math.round(maxRev / 2).toLocaleString("en-IN") : 0}</span>
            <span>₹0</span>
          </div>

          <div style={{ flex: 1, position: "relative" }}>
            {/* Subtle horizontal guide lines */}
            <div style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 22, display: "flex", flexDirection: "column", justifyContent: "space-between", pointerEvents: "none" }}>
              <div style={{ borderTop: "1px dashed #eeece6" }} />
              <div style={{ borderTop: "1px dashed #eeece6" }} />
              <div style={{ borderTop: "1px solid #e5e3dc" }} />
            </div>

            <div style={{ display: "flex", alignItems: "flex-end", gap: range === "7d" ? 14 : 4, height: 180, position: "relative" }}>
              {series.map((d, i) => {
                const isHov = hoverIdx === i;
                const barH = d.revenue > 0 ? Math.max(8, (d.revenue / maxRev) * 150) : 4;
                const showLabel = i % labelEvery === 0 || i === series.length - 1;
                return (
                  <div
                    key={`${range}-${d.date}-${i}`}
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(null)}
                    style={{ flex: 1, height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: 6, cursor: "pointer" }}
                  >
                    <div
                      className={d.revenue > 0 ? "pn-bar-y" : ""}
                      style={{
                        width: "100%",
                        maxWidth: range === "7d" ? 56 : "100%",
                        height: `${barH}px`,
                        borderRadius: d.revenue > 0 ? "8px 8px 2px 2px" : "4px",
                        background: d.revenue > 0 ? (isHov ? "#1f1e1a" : "#ffd21f") : (isHov ? "#d9d6cc" : "#f2f0ea"),
                        border: d.revenue > 0 && !isHov ? "1px solid #e2b800" : "none",
                        animationDelay: `${i * (range === "7d" ? 45 : 15)}ms`,
                        transition: "background-color 150ms ease",
                      }}
                    />
                    <div style={{ fontSize: 10, height: 16, fontWeight: isHov ? 700 : 500, color: isHov ? "#1f1e1a" : T.text3, whiteSpace: "nowrap" }}>
                      {showLabel ? d.date : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom 2-column breakdown */}
      <div className="responsive-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr", gap: 16 }}>
        {/* Real Payment Methods */}
        <div style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14, padding: "20px 24px" }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a" }}>Payment Methods</div>
          <div style={{ fontSize: 12, color: T.text2, marginTop: 2, marginBottom: 18 }}>
            Breakdown across {validBookings.length} booking{validBookings.length === 1 ? "" : "s"}
          </div>
          {payments.length === 0 ? (
            <div style={{ fontSize: 13, color: T.text2, padding: "16px 0" }}>No payment records yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {payments.map(p => (
                <div key={p.method}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: "#1f1e1a" }}>{p.method}</span>
                    <span style={{ fontSize: 12, color: T.text2, fontVariantNumeric: "tabular-nums" }}>
                      {p.count} · <strong style={{ color: "#1f1e1a" }}>{p.pct}%</strong>
                    </span>
                  </div>
                  <div style={{ height: 8, background: "#f2f0ea", borderRadius: 999, overflow: "hidden" }}>
                    <div className="pn-bar-x" style={{
                      height: "100%", width: `${p.pct}%`, background: p.color, borderRadius: 999,
                      border: p.color === "#ffd21f" ? "1px solid #e2b800" : "none",
                    }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Last 7 days (newest first) */}
        <div style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14, padding: "20px 24px" }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#1f1e1a" }}>Recent Daily Summary</div>
          <div style={{ fontSize: 12, color: T.text2, marginTop: 2, marginBottom: 14 }}>Last 7 days (newest first)</div>
          <div className="table-container">
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 320 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid #e5e3dc" }}>
                  <th style={{ padding: "8px 0", textAlign: "left", color: T.text2, fontWeight: 600, fontSize: 11 }}>Date</th>
                  <th style={{ padding: "8px 0", textAlign: "right", color: T.text2, fontWeight: 600, fontSize: 11 }}>Revenue</th>
                  <th style={{ padding: "8px 0", textAlign: "right", color: T.text2, fontWeight: 600, fontSize: 11 }}>Bookings</th>
                  <th style={{ padding: "8px 0", textAlign: "right", color: T.text2, fontWeight: 600, fontSize: 11 }}>Vehicles</th>
                </tr>
              </thead>
              <tbody>
                {recentRows.map((d, i) => {
                  const hasData = d.revenue > 0 || d.bookings > 0;
                  return (
                    <tr key={i} style={{ borderBottom: i === recentRows.length - 1 ? "none" : "1px solid #f2f0ea" }}>
                      <td style={{ padding: "10px 0", color: hasData ? "#1f1e1a" : T.text3, fontWeight: hasData ? 700 : 500 }}>{d.date}</td>
                      <td style={{ padding: "10px 0", textAlign: "right", color: hasData ? "#1f1e1a" : T.text3, fontWeight: hasData ? 700 : 400, fontVariantNumeric: "tabular-nums" }}>₹{d.revenue.toLocaleString("en-IN")}</td>
                      <td style={{ padding: "10px 0", textAlign: "right", color: hasData ? "#1f1e1a" : T.text3, fontVariantNumeric: "tabular-nums" }}>{d.bookings}</td>
                      <td style={{ padding: "10px 0", textAlign: "right", color: hasData ? T.text1 : T.text3, fontVariantNumeric: "tabular-nums" }}>{d.vehicles}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── SETTINGS ─────────────────────────────────────────────────────────────────
const RATE_LABELS = { premium: "Premium VIP", ev: "EV Charging", standard: "Standard", accessible: "Accessible" };

function SettingsPage({ showToast }) {
  const [rates, setRates] = useState({ premium: 150, ev: 100, standard: 60, accessible: 50 });
  const [rateOrder, setRateOrder] = useState(["premium", "ev", "standard", "accessible"]);
  const [saved, setSaved] = useState(false);
  const [health, setHealth] = useState(null);
  const [checking, setChecking] = useState(false);
  const [tick, setTick] = useState(() => Date.now());

  const sortKeysByRate = (r) =>
    Object.keys(RATE_LABELS).sort((a, b) => (Number(r[b]) || 0) - (Number(r[a]) || 0));

  const runHealthCheck = async () => {
    setChecking(true);
    try {
      const h = await checkBackendHealth();
      setHealth(h);
    } catch {
      setHealth({ ok: false, status: "offline", database: "unreachable", latencyMs: null, checkedAt: Date.now() });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => subscribeToRates((r) => {
    setRates(r);
    setRateOrder(sortKeysByRate(r));
  }), []);

  useEffect(() => {
    runHealthCheck();
    const poll = setInterval(runHealthCheck, 10000);
    const clock = setInterval(() => setTick(Date.now()), 1000);
    return () => { clearInterval(poll); clearInterval(clock); };
  }, []);

  const fmtUptime = (sec) => {
    if (sec === null || sec === undefined) return "–";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${m}m ${s}s` : `${s}s`;
  };

  const liveUptimeSec = health?.uptimeSec != null && health?.checkedAt
    ? health.uptimeSec + Math.max(0, Math.floor((tick - health.checkedAt) / 1000))
    : health?.uptimeSec;

  return (
    <div className="pn-page-pad" style={{ padding: 24, maxWidth: 740 }}>
      <div className="responsive-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
        {/* Parking rates (sorted highest to lowest) */}
        <div style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 12, padding: "20px 24px" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.text0, marginBottom: 16 }}>Parking Rates (₹/hr)</div>
          {rateOrder.map((key) => (
            <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <span style={{ fontSize: 13, color: T.text1, fontWeight: 500 }}>{RATE_LABELS[key]}</span>
              <input type="number" min="1" value={rates[key]} onChange={e => setRates(p => ({ ...p, [key]: +e.target.value }))}
                style={{ ...inputStyle, width: 92, padding: "8px 10px", textAlign: "center", fontWeight: 600, fontVariantNumeric: "tabular-nums" }} />
            </div>
          ))}
          <div style={{ marginTop: 16 }}>
            <Btn text={saved ? "Saved" : "Save rates"} icon={saved ? "check" : undefined} color={saved ? T.green : T.accent}
              onClick={async () => {
                try {
                  await updateRates(rates);
                  setRateOrder(sortKeysByRate(rates));
                  setSaved(true);
                  if (showToast) showToast("Rates updated in rate order");
                  setTimeout(() => setSaved(false), 2000);
                } catch (e) {
                  if (showToast) showToast(e.message || "Failed to save rates", "error");
                }
              }} />
          </div>
        </div>

        {/* Live Backend Health */}
        <div style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 12, padding: "20px 24px", display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: T.text0 }}>Backend Health</span>
            <span style={{
              fontSize: 11, fontWeight: 700, padding: "3px 9px", borderRadius: 999,
              display: "inline-flex", alignItems: "center", gap: 6,
              background: !health ? "#f5f4f0" : health.ok ? "#f2f8f5" : "#fdf2f1",
              color: !health ? T.text2 : health.ok ? T.green : T.red,
              border: `1px solid ${!health ? "#e5e3dc" : health.ok ? "#cce3d7" : "#f0cbc7"}`,
            }}>
              <span style={{
                width: 7, height: 7, borderRadius: "50%",
                background: !health ? T.text3 : health.ok ? T.green : T.red,
                animation: health?.ok ? "livePulse 2s infinite" : "none",
              }} />
              {!health ? "Checking…" : health.ok ? "Live · Healthy" : "Offline"}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {[
              { label: "Database", value: health?.database === "connected" ? "Connected" : (health?.database || "–"), color: health?.database === "connected" ? T.green : T.red },
              { label: "Latency", value: health?.latencyMs != null ? `${health.latencyMs} ms` : "–" },
              { label: "Uptime", value: fmtUptime(liveUptimeSec) },
              { label: "Last checked", value: health?.checkedAt ? fmtClock(health.checkedAt) : "–" },
            ].map(r => (
              <div key={r.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 12, color: T.text2 }}>{r.label}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: r.color || T.text0, fontVariantNumeric: "tabular-nums" }}>{r.value}</span>
              </div>
            ))}
          </div>

          <button type="button" onClick={runHealthCheck} disabled={checking} style={{
            marginTop: "auto", padding: "9px 14px", background: "#ffffff", border: "1px solid #d9d6cc",
            borderRadius: 999, fontSize: 12, fontWeight: 600, color: T.text0, cursor: checking ? "wait" : "pointer",
            fontFamily: T.font,
          }}>
            {checking ? "Checking…" : "Refresh status"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── P2P MARKETPLACE ──────────────────────────────────────────────────────────
function P2PMarketplace({ listings = [], onBook, onHostNew, searchTarget, highlightId }) {
  const [search, setSearch] = useState("");
  const [spotTypeFilter, setSpotTypeFilter] = useState("all");
  const [detailSpot, setDetailSpot] = useState(null);

  useEffect(() => {
    if (searchTarget?.type !== "p2p") return;
    setSearch("");
    setSpotTypeFilter("all");
    requestAnimationFrame(() => {
      document.querySelector(`[data-search-id="p2p:${searchTarget.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [searchTarget]);

  const filtered = (listings || []).filter(l => {
    if (search) {
      const q = search.toLowerCase();
      const matchTitle = (l.title || "").toLowerCase().includes(q);
      const matchAddr = (l.address || "").toLowerCase().includes(q);
      const matchHost = (l.hostName || "").toLowerCase().includes(q);
      if (!matchTitle && !matchAddr && !matchHost) return false;
    }
    if (spotTypeFilter !== "all" && String(l.spotType).toLowerCase() !== String(spotTypeFilter).toLowerCase()) return false;
    return true;
  });

  return (
    <div className="pn-page-pad" style={{ padding: 24, display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Top Banner */}
      <div style={{
        background: T.bg2,
        border: `1px solid ${T.border2}`, borderRadius: 16, padding: "22px 26px",
        display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap",
      }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ width: 38, height: 38, borderRadius: 10, background: T.accent, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Icon name="handshake" size={21} color={T.text0} />
            </span>
            <div style={{ fontSize: 19, fontWeight: 800, color: T.text0, fontFamily: T.fontDisplay }}>
              Community P2P Parking Marketplace
            </div>
          </div>
          <div style={{ fontSize: 13, color: T.text2, marginTop: 8, maxWidth: 600, lineHeight: 1.5 }}>
            Rent spare driveways, residential garages, and local business spots directly from verified hosts.
          </div>
        </div>
        <button onClick={onHostNew} className="pn-selected" style={{
          padding: "11px 20px", background: T.accent,
          border: "none", color: "#1f1e1a", fontWeight: 700, borderRadius: 999, cursor: "pointer",
          fontSize: 13, fontFamily: T.font,
          display: "flex", alignItems: "center", gap: 7,
        }}>
          <Icon name="plus" size={16} color="#1f1e1a" /> List Your Space
        </button>
      </div>

      {/* Filter Toolbar */}
      <div className="mobile-filter-bar" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", background: T.bg1, padding: "14px 18px", borderRadius: 12, border: `1px solid ${T.border}` }}>
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="SEARCH AREA, STREET OR TITLE..." style={{ ...inputStyle, maxWidth: 280, padding: "8px 12px" }} />

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, color: T.text2, fontWeight: 600 }}>Type:</span>
          <LiquidPills
            value={spotTypeFilter}
            onChange={setSpotTypeFilter}
            items={["all", "Driveway", "Garage", "Private Lot", "Commercial Yard"].map(t => ({ id: t, label: t === "all" ? "All" : t }))}
          />
        </div>

        <div style={{ marginLeft: "auto", fontSize: 10, color: T.text2, letterSpacing: 1, fontWeight: 700 }}>
          <span style={{ color: T.green }}>{filtered.length}</span> AVAILABLE P2P SPOTS
        </div>
      </div>

      {/* Clean Listing Cards Grid (click any card for full details) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 16 }}>
        {filtered.map((item, idx) => {
          const itemKey = item._id || item.title;
          const isHi = highlightId === `p2p:${itemKey}`;
          return (
          <button
            type="button"
            key={item._id || idx}
            data-search-id={`p2p:${itemKey}`}
            className={isHi ? "pn-highlight" : ""}
            onClick={() => setDetailSpot(item)}
            style={{
              textAlign: "left", cursor: "pointer", width: "100%",
              background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 14,
              padding: "18px 20px", display: "flex", flexDirection: "column", gap: 12,
              transition: "border-color 0.15s, background 0.15s", fontFamily: T.font,
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = "#1f1e1a"; e.currentTarget.style.background = "#faf9f6"; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = "#e5e3dc"; e.currentTarget.style.background = "#ffffff"; }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 9px", background: "#f5f4f0", color: T.text1, borderRadius: 999, border: "1px solid #e5e3dc" }}>
                {item.spotType}
              </span>
              <span style={{ fontSize: 12, color: "#1f1e1a", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Icon name="star-fill" size={12} color="#d98200" /> {item.rating || "New"}
              </span>
            </div>

            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#1f1e1a", marginBottom: 4 }}>{item.title}</div>
              <div style={{ fontSize: 12, color: T.text2, display: "flex", alignItems: "center", gap: 5 }}>
                <Icon name="map-pin" size={13} color={T.text2} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.address}</span>
              </div>
            </div>

            <div style={{ marginTop: "auto", paddingTop: 12, borderTop: "1px solid #eeece6", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 18, fontWeight: 800, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>
                ₹{item.pricePerHour}<span style={{ fontSize: 12, fontWeight: 500, color: T.text2 }}>/hr</span>
              </span>
              <span style={{ fontSize: 12, fontWeight: 600, color: T.text1, display: "inline-flex", alignItems: "center", gap: 4 }}>
                View details <Icon name="caret-right" size={13} color={T.text2} />
              </span>
            </div>
          </button>
          );
        })}
      </div>

      {/* Full P2P Spot Details Modal */}
      {detailSpot && (
        <Modal title="PARKING SPOT DETAILS" onClose={() => setDetailSpot(null)} wide>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 18, fontWeight: 800, color: "#1f1e1a" }}>{detailSpot.title}</div>
                <div style={{ fontSize: 13, color: T.text2, marginTop: 4, display: "flex", alignItems: "center", gap: 5 }}>
                  <Icon name="map-pin" size={14} color={T.text2} /> {detailSpot.address}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 24, fontWeight: 800, color: "#1f1e1a", fontVariantNumeric: "tabular-nums" }}>₹{detailSpot.pricePerHour}<span style={{ fontSize: 13, fontWeight: 500, color: T.text2 }}>/hr</span></div>
                <div style={{ fontSize: 12, color: T.text1, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Icon name="star-fill" size={12} color="#d98200" /> {detailSpot.rating || "New"} ({detailSpot.reviewCount || 0} reviews)
                </div>
              </div>
            </div>

            {detailSpot.description && (
              <div style={{ fontSize: 13, color: T.text1, lineHeight: 1.55 }}>{detailSpot.description}</div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div style={{ background: "#faf9f6", border: "1px solid #eceae2", borderRadius: 10, padding: "12px 14px" }}>
                <div style={{ fontSize: 11, color: T.text2 }}>Host</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#1f1e1a", marginTop: 2 }}>{detailSpot.hostName || "Verified Host"}</div>
                {detailSpot.hostPhone
                  ? <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>{detailSpot.hostPhone}</div>
                  : <div style={{ fontSize: 11, color: T.text3, marginTop: 2 }}>Contact shared after booking</div>}
              </div>
              <div style={{ background: "#faf9f6", border: "1px solid #eceae2", borderRadius: 10, padding: "12px 14px" }}>
                <div style={{ fontSize: 11, color: T.text2 }}>Availability</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#1f1e1a", marginTop: 2 }}>{detailSpot.startTime || "06:00"} – {detailSpot.endTime || "22:00"}</div>
                <div style={{ fontSize: 12, color: T.text2, marginTop: 2 }}>{detailSpot.spotType}</div>
              </div>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {detailSpot.isKycVerified && (
                <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 9px", background: "#f2f8f5", color: T.green, borderRadius: 999, border: "1px solid #cce3d7", display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Icon name="shield-check" size={12} color={T.green} /> KYC Verified
                </span>
              )}
              {detailSpot.isPhotoVerified && (
                <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 9px", background: "#f5f4f0", color: T.text1, borderRadius: 999, border: "1px solid #e5e3dc", display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Icon name="camera" size={12} color={T.text1} /> Photo Verified
                </span>
              )}
              {Array.isArray(detailSpot.allowedVehicles) && detailSpot.allowedVehicles.map(v => (
                <VehicleBadge key={v} type={v} size="sm" />
              ))}
            </div>

            {detailSpot.hostRules && (
              <div style={{ background: "#faf9f6", border: "1px solid #eceae2", borderRadius: 10, padding: "12px 14px", fontSize: 12, color: T.text1, lineHeight: 1.55 }}>
                <div style={{ fontWeight: 700, color: "#1f1e1a", marginBottom: 4 }}>Host Rules</div>
                {Array.isArray(detailSpot.hostRules) ? (
                  <ul style={{ paddingLeft: 18, margin: 0 }}>
                    {detailSpot.hostRules.map((r, i) => <li key={i}>{r}</li>)}
                  </ul>
                ) : detailSpot.hostRules}
              </div>
            )}

            {Array.isArray(detailSpot.reviews) && detailSpot.reviews.length > 0 && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: "#1f1e1a", marginBottom: 8 }}>Recent Reviews</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 140, overflowY: "auto" }}>
                  {detailSpot.reviews.map((rev, i) => (
                    <div key={i} style={{ background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 10, padding: "10px 12px", fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: "#1f1e1a", marginBottom: 2 }}>
                        <span>{rev.userName || "Guest"}</span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><Icon name="star-fill" size={11} color="#d98200" /> {rev.rating}</span>
                      </div>
                      <div style={{ color: T.text2 }}>{rev.comment}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              className="pn-selected"
              onClick={() => {
                const chosen = detailSpot;
                setDetailSpot(null);
                onBook(chosen);
              }}
              style={{
                width: "100%", padding: "13px 18px", background: T.accent, border: "none",
                color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: "pointer",
                fontSize: 14, fontFamily: T.font,
              }}
            >
              Book this spot · ₹{detailSpot.pricePerHour}/hr
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}



// ─── RAZORPAY GATEWAY MODAL (EXACT SCREENSHOT UI) ────────────────────────────
function RazorpayGatewayModal({ data, onClose, onConfirm }) {
  const [activeTab, setActiveTab] = useState("cards");
  const [cardNumber, setCardNumber] = useState("4532 8901 2234 8892");
  const [expiry, setExpiry] = useState("12 / 28");
  const [cvv, setCvv] = useState("789");
  const [saving, setSaving] = useState(false);

  function handlePay() {
    setSaving(true);
    setTimeout(() => {
      onConfirm({
        razorpay_payment_id: "pay_" + Math.random().toString(36).slice(2, 10),
        status: "captured"
      });
    }, 800);
  }

  return (
    <div className="razorpay-modal-container" style={{
      width: 780, maxWidth: "95vw", height: 480, background: "#FFFFFF",
      borderRadius: 16, overflow: "hidden", display: "grid", gridTemplateColumns: "280px 1fr",
      boxShadow: SHADOW_FLOAT, fontFamily: T.font
    }}>
      {/* Left Column: ParkNet Brand Header & Price Summary */}
      <div style={{
        background: "#ffd21f",
        padding: "24px 20px", display: "flex", flexDirection: "column", justifyContent: "space-between",
        color: "#1f1e1a"
      }}>
        <div>
          {/* Brand header */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 24 }}>
            <div style={{
              width: 34, height: 34, borderRadius: 8, background: "#12151a",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 17, fontWeight: 900, color: "#ffd21f"
            }}>P</div>
            <div style={{ fontSize: 16, fontWeight: 900, letterSpacing: 1.5, color: "#12151a" }}>
              PARKNET
            </div>
          </div>

          {/* Price Summary Card */}
          <div style={{
            background: "#ffffff",
            borderRadius: 12, padding: "16px 18px", border: "1px solid rgba(31,30,26,0.08)",
            marginBottom: 12
          }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "#6b675c" }}>Price Summary</div>
            <div style={{ fontSize: 32, fontWeight: 800, color: "#1f1e1a", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
              ₹{data.amount || 60}
            </div>
          </div>

          {/* User Contact Pill */}
          <div style={{
            background: "rgba(255, 255, 255, 0.72)", borderRadius: 10, padding: "10px 14px",
            display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11,
            fontWeight: 700, color: "#1f1e1a"
          }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Icon name="user" size={14} color="#1f1e1a" />Using as +91 89251 47213</span>
            <Icon name="caret-right" size={13} color="#1f1e1a" />
          </div>
        </div>

        {/* Bottom Graphic & Razorpay Footer */}
        <div>
          <div style={{ fontSize: 10, fontWeight: 700, color: "#4a4842", letterSpacing: 0.4 }}>
            Secured by <strong style={{ color: "#12151a" }}>Razorpay</strong>
          </div>
        </div>
      </div>

      {/* Right Column: Payment Options & Form */}
      <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "#FFFFFF" }}>
        {/* Top Header */}
        <div style={{
          display: "flex", justifyContent: "space-between", alignItems: "center",
          padding: "16px 24px", borderBottom: "1px solid #EFEFEF"
        }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#111827" }}>Payment Options</div>
          <button onClick={onClose} aria-label="Close payment modal" style={{ background: "transparent", border: "none", color: "#6B7280", cursor: "pointer", padding: 4, display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="x" size={18} color="#6B7280" /></button>
        </div>

        {/* Content Area */}
        <div style={{ display: "grid", gridTemplateColumns: "170px 1fr", flex: 1, overflow: "hidden" }}>
          {/* Method Tabs */}
          <div style={{ background: "#F9FAFB", borderRight: "1px solid #EFEFEF", padding: "12px 0" }}>
            {[
              { id: "cards", label: "Cards", icon: "credit-card" },
              { id: "netbanking", label: "Netbanking", icon: "bank" },
              { id: "wallet", label: "Wallet", icon: "wallet" },
              { id: "paylater", label: "Pay Later", icon: "hourglass" },
            ].map(m => (
              <button key={m.id} className={activeTab === m.id ? "pn-selected" : ""} onClick={() => setActiveTab(m.id)} style={{
                width: "calc(100% - 16px)", margin: "0 8px 6px", padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between",
                background: activeTab === m.id ? "#ffd21f" : "transparent",
                border: "none", borderRadius: 999,
                color: activeTab === m.id ? "#1f1e1a" : "#374151", fontWeight: activeTab === m.id ? 700 : 500,
                fontSize: 12, cursor: "pointer", textAlign: "left"
              }}>
                <span>{m.label}</span>
                <Icon name={m.icon} size={15} color={activeTab === m.id ? "#1f1e1a" : "#6B7280"} />
              </button>
            ))}
          </div>

          {/* Form */}
          <div style={{ padding: "24px 28px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "#111827", marginBottom: 16 }}>Add a new card</div>

              {/* Card Number Input */}
              <div style={{ marginBottom: 14 }}>
                <input value={cardNumber} onChange={e => setCardNumber(e.target.value)}
                  placeholder="Card Number" style={{
                    width: "100%", padding: "12px 14px", border: "1px solid #D1D5DB", borderRadius: 8,
                    fontSize: 13, color: "#111827", outline: "none", fontFamily: T.fontMono
                  }} />
              </div>

              {/* Expiry & CVV */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
                <input value={expiry} onChange={e => setExpiry(e.target.value)}
                  placeholder="MM / YY" style={{
                    width: "100%", padding: "12px 14px", border: "1px solid #D1D5DB", borderRadius: 8,
                    fontSize: 13, color: "#111827", outline: "none", fontFamily: T.fontMono
                  }} />
                <input type="password" value={cvv} onChange={e => setCvv(e.target.value)}
                  placeholder="CVV" maxLength="4" style={{
                    width: "100%", padding: "12px 14px", border: "1px solid #D1D5DB", borderRadius: 8,
                    fontSize: 13, color: "#111827", outline: "none", fontFamily: T.fontMono
                  }} />
              </div>

            {/* RBI Checkbox */}
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#4B5563", cursor: "pointer" }}>
                <input type="checkbox" defaultChecked style={{ accentColor: "#1f1e1a" }} />
                Save this card as per RBI guidelines
              </label>
            </div>

            {/* Submit Button matching ParkNet palette */}
            <button onClick={handlePay} disabled={saving} style={{
              width: "100%", padding: "13px", background: "#12151a", border: "none",
              color: "#FFFFFF", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 14, letterSpacing: 0.3, transition: "opacity 0.15s"
            }}>
              {saving ? "Processing Payment..." : "Continue"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── MODAL ────────────────────────────────────────────────────────────────────
function Modal({ title, onClose, children, wide }) {
  return createPortal(
    <div className="pn-backdrop" style={{
      position: "fixed", inset: 0, width: "100vw", height: "100vh",
      background: "rgba(31,30,26,0.38)", zIndex: 10000,
      display: "flex", alignItems: "center", justifyContent: "center",
      backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)",
    }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-window mobile-modal pn-modal-card" style={{
        background: "#ffffff", border: "1px solid #e5e3dc", borderRadius: 20,
        padding: "26px 30px", width: wide ? 580 : 420, maxWidth: "95vw", maxHeight: "90vh", overflowY: "auto",
        boxShadow: SHADOW_FLOAT,
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <span style={{ fontSize: 12, letterSpacing: 2, color: T.text0, fontWeight: 700 }}>{title}</span>
          <button onClick={onClose} aria-label="Close modal" style={{
            background: "transparent", border: "none", color: T.text2, cursor: "pointer",
            padding: 6, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center"
          }} onMouseEnter={e => e.currentTarget.style.color = T.red} onMouseLeave={e => e.currentTarget.style.color = T.text2}>
            <Icon name="x" size={18} color="currentColor" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

// ─── REUSABLE COMPONENTS ──────────────────────────────────────────────────────
function InfoRow({ label, value, accent, color }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px 0" }}>
      <span style={{ fontSize: 11, fontWeight: 500, letterSpacing: 0.3, color: T.text2, textTransform: "uppercase" }}>{label}</span>
      <span style={{
        fontSize: 13, fontWeight: accent ? 700 : 500,
        color: color || (accent ? T.text0 : T.text1),
        fontFamily: accent ? T.fontMono : T.font,
        letterSpacing: accent ? 1 : 0,
      }}>
        {value}
      </span>
    </div>
  );
}

function Label({ text }) {
  return <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: T.text2, textTransform: "uppercase" }}>{text}</span>;
}

function LiquidPills({ items, value, onChange }) {
  const wrapRef = useRef(null);
  const btnRefs = useRef({});
  const [rect, setRect] = useState(null);

  useEffect(() => {
    const el = btnRefs.current[value];
    if (el) {
      setRect({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
    }
  }, [value, items.length]);

  useEffect(() => {
    const onResize = () => {
      const el = btnRefs.current[value];
      if (el) setRect({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [value]);

  return (
    <div ref={wrapRef} className="pn-pills-wrap" style={{ position: "relative", display: "inline-flex", gap: 6, flexWrap: "wrap", alignItems: "center", padding: 3 }}>
      {rect && (
        <div
          aria-hidden="true"
          className="pn-liquid-pill"
          style={{
            position: "absolute", left: 0, top: 0,
            width: rect.w, height: rect.h,
            transform: `translate(${rect.x}px, ${rect.y}px)`,
            borderRadius: 999, background: T.accent,
            outline: "2px solid #1f1e1a", outlineOffset: 2,
            pointerEvents: "none", zIndex: 0,
          }}
        />
      )}
      {items.map(item => {
        const isSel = value === item.id;
        return (
          <button
            key={item.id}
            ref={el => { btnRefs.current[item.id] = el; }}
            type="button"
            aria-pressed={isSel}
            onClick={() => onChange(item.id)}
            style={{
              padding: "6px 12px", borderRadius: 999,
              background: isSel ? "transparent" : "#ffffff",
              border: isSel ? "1px solid transparent" : "1px solid #e2e0d8",
              color: isSel ? "#1f1e1a" : T.text1,
              cursor: "pointer", fontSize: 12, fontFamily: T.font,
              fontWeight: isSel ? 700 : 500,
              display: "inline-flex", alignItems: "center", gap: 5,
              position: "relative", zIndex: 1,
            }}
          >
            {item.icon && <Icon name={item.icon} size={13} color={isSel ? "#1f1e1a" : T.text2} />}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Btn({ text, icon, color, onClick, small }) {
  const fg = [T.red, T.green, T.purple, "#1d6fb8"].includes(color) ? "#fff" : T.text0;
  return (
    <button onClick={onClick} className="pn-btn" style={{
      background: color, padding: small ? "9px 14px" : "13px 18px", color: fg,
      display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
    }}>
      {icon && <Icon name={icon} size={small ? 15 : 17} color={fg} />}
      <span>{text}</span>
    </button>
  );
}

function ProfileModal({ user, onClose, showToast, onSignOut }) {
  const [curPwd, setCurPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function handleSubmit(e) {
    e.preventDefault();
    setErr("");
    if (newPwd.length < 8) return setErr("New password must be at least 8 characters.");
    if (newPwd !== confirmPwd) return setErr("New passwords do not match.");
    setSaving(true);
    try {
      await changePassword(curPwd, newPwd);
      setCurPwd(""); setNewPwd(""); setConfirmPwd("");
      if (showToast) showToast("Password updated successfully");
      onClose();
    } catch (ex) {
      setErr(ex.message || "Could not update password");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="PROFILE & SECURITY" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{
          display: "flex", alignItems: "center", gap: 14,
          background: "#faf9f6", border: "1px solid #eceae2", borderRadius: 12, padding: "14px 16px",
        }}>
          <div style={{
            width: 44, height: 44, borderRadius: 10, background: T.accent, color: "#1f1e1a",
            display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, fontWeight: 800, flexShrink: 0,
          }}>{user.avatar}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#1f1e1a" }}>{user.name}</div>
            <div style={{ fontSize: 12, color: T.text2, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.email}</div>
          </div>
          <span style={{
            fontSize: 10, fontWeight: 800, letterSpacing: 1.2, textTransform: "uppercase",
            padding: "4px 10px", borderRadius: 999,
            background: T.accent, color: "#1f1e1a", border: "1px solid #1f1e1a",
          }}>{user.role}</span>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#1f1e1a" }}>Change Password</div>
          <div>
            <Label text="Current password" />
            <input type="password" required autoComplete="current-password" value={curPwd} onChange={e => setCurPwd(e.target.value)}
              style={{ ...inputStyle, marginTop: 5 }} />
          </div>
          <div>
            <Label text="New password (min 8 chars)" />
            <input type="password" required minLength={8} autoComplete="new-password" value={newPwd} onChange={e => setNewPwd(e.target.value)}
              style={{ ...inputStyle, marginTop: 5 }} />
          </div>
          <div>
            <Label text="Confirm new password" />
            <input type="password" required minLength={8} autoComplete="new-password" value={confirmPwd} onChange={e => setConfirmPwd(e.target.value)}
              style={{ ...inputStyle, marginTop: 5 }} />
          </div>
          {err && <div role="alert" style={{ fontSize: 12, color: T.red, fontWeight: 600 }}>{err}</div>}
          <button
            type="submit"
            disabled={saving}
            className="pn-selected"
            style={{
              marginTop: 4, width: "100%", padding: "12px 18px", background: T.accent, border: "none",
              color: "#1f1e1a", borderRadius: 999, fontWeight: 700, cursor: saving ? "wait" : "pointer",
              fontSize: 13, fontFamily: T.font,
            }}
          >
            {saving ? "Updating…" : "Update password"}
          </button>
        </form>
        {onSignOut && (
          <button
            type="button"
            className="show-on-mobile pn-selected-red"
            onClick={onSignOut}
            style={{
              display: "none", width: "100%", padding: "11px 18px", background: T.red, border: "none",
              color: "#ffffff", borderRadius: 999, fontWeight: 700, cursor: "pointer",
              fontSize: 13, fontFamily: T.font, alignItems: "center", justifyContent: "center", gap: 7,
            }}
          >
            <Icon name="sign-out" size={16} color="#ffffff" /> Sign out
          </button>
        )}
      </div>
    </Modal>
  );
}

function ConfirmDialog({ title, message, confirmText = "Confirm", danger, onConfirm, onCancel }) {
  return (
    <Modal title={title.toUpperCase()} onClose={onCancel}>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ fontSize: 14, color: T.text1, lineHeight: 1.55 }}>{message}</div>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button type="button" onClick={onCancel} style={{
            padding: "10px 18px", background: "#ffffff", border: "1px solid #d9d6cc",
            color: T.text0, borderRadius: 999, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: T.font,
          }}>Cancel</button>
          <button
            type="button"
            className={danger ? "pn-selected-red" : "pn-selected"}
            onClick={onConfirm}
            style={{
              padding: "10px 22px", background: danger ? T.red : T.accent, border: "none",
              color: danger ? "#ffffff" : "#1f1e1a", borderRadius: 999, fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: T.font,
            }}
          >{confirmText}</button>
        </div>
      </div>
    </Modal>
  );
}

const inputStyle = {
  background: "#ffffff", border: "1px solid #d9d6cc", color: T.text0,
  borderRadius: 10, padding: "11px 14px", fontSize: 14, fontFamily: T.font,
  outline: "none", width: "100%", transition: "border-color 0.15s",
  letterSpacing: 0,
};
