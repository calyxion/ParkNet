const { Server } = require('socket.io');

const initSocket = (server) => {
  const io = new Server(server, {
    cors: {
      origin: process.env.FRONTEND_URL || 'http://localhost:5173',
      methods: ['GET', 'POST']
    }
  });

  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.id}`);

    socket.on('join_parking', async (parkingId, token) => {
      let userId;
      try {
        userId = require('jsonwebtoken').verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] }).id;
      } catch (_) {
        return; // signed-out clients receive nothing
      }
      socket.join(userId); // private room for waitlist alerts
      // Blocks listening in on other users' private rooms
      const ok = parkingId === 'DEFAULT_PARKING_ID' || (typeof parkingId === 'string' && /^[a-f\d]{24}$/i.test(parkingId)
        && await require('../models/Parking').exists({ _id: parkingId }).catch(() => null));
      if (!ok) return;
      socket.join(parkingId);
      console.log(`User ${socket.id} joined room ${parkingId}`);
    });

    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.id}`);
    });
  });

  global.io = io;
};

module.exports = initSocket;
