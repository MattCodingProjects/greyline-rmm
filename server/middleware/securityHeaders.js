// Baseline security response headers (no external dependency). The service is a
// JSON API + operator dashboard behind Caddy; these are the standard hardening
// headers that were previously absent.
//
//  - X-Content-Type-Options: nosniff  — stop MIME sniffing of API responses.
//  - X-Frame-Options: DENY            — the dashboard is never framed.
//  - Referrer-Policy: no-referrer     — don't leak URLs to third parties.
//  - Strict-Transport-Security        — force HTTPS (prod only; dev/test is HTTP).
module.exports = function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
};
