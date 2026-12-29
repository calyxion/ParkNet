const express = require('express');
const { getP2PListings, createP2PListing, addP2PReview } = require('../controllers/p2p.controller');
const { protect, optionalAuth } = require('../middleware/auth.middleware');


const router = express.Router();

router.route('/')
  .get(optionalAuth, getP2PListings)
  .post(protect, createP2PListing);

router.route('/:id/review')
  .post(protect, addP2PReview);

module.exports = router;
