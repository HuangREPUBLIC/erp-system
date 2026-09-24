"use strict";
// 审核流转与审核列表。谁能做哪一步在 review.service 里判断。
const express = require("express");

function createReviewRoutes({ services, mw }) {
  const r = express.Router();
  const auth = mw.authRequired;
  const review = services.review;

  r.post("/styles/:id/submit", auth, (req, res) => res.json(review.submit(req.params.id, req.body.version, req.user)));
  r.post("/styles/:id/withdraw", auth, (req, res) => res.json(review.withdraw(req.params.id, req.body.version, req.user)));
  r.post("/styles/:id/approve", auth, (req, res) => res.json(review.approve(req.params.id, req.body.version, req.user)));
  r.post("/styles/:id/reject", auth, (req, res) =>
    res.json(review.reject(req.params.id, req.body.version, req.body.reason, req.user)));
  r.post("/styles/:id/reopen", auth, (req, res) => res.json(review.reopen(req.params.id, req.body.version, req.user)));

  r.get("/reviews", auth, (req, res) => res.json({ styles: review.pending(req.user) }));

  return r;
}

module.exports = { createReviewRoutes };
