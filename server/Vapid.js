/*
 * Web Push sign-in (VAPID, RFC 8292). Apps Script has no ES256 signing, so the
 * P-256 maths is done here with BigInt. Pushes carry no payload, which means no
 * payload encryption: the service worker asks the API what is pending.
 */
var Vapid = (function () {
  var B = BigInt, ZERO = B(0), ONE = B(1), TWO = B(2), THREE = B(3), EIGHT = B(8);
  var P = B('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
  var N = B('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  var G = [B('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
    B('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'), ONE];

  function mod(a, m) { var r = a % m; return r < ZERO ? r + m : r; }
  function inverse(a, m) {
    var r0 = m, r1 = mod(a, m), t0 = ZERO, t1 = ONE;
    while (r1 > ZERO) {
      var q = r0 / r1, r = r0 - q * r1, t = t0 - q * t1;
      r0 = r1; r1 = r; t0 = t1; t1 = t;
    }
    return mod(t0, m);
  }
  // Jacobian coordinates; null is the point at infinity.
  function double(p) {
    if (!p) return null;
    var zz = p[2] * p[2] % P, yy = p[1] * p[1] % P, s = B(4) * p[0] * yy % P;
    var m = THREE * (p[0] - zz) * (p[0] + zz) % P;
    var x = mod(m * m - TWO * s, P);
    return [x, mod(m * (s - x) - EIGHT * yy * yy, P), mod(TWO * p[1] * p[2], P)];
  }
  function add(p, q) {
    if (!p) return q;
    if (!q) return p;
    var pz = p[2] * p[2] % P, qz = q[2] * q[2] % P;
    var u1 = p[0] * qz % P, u2 = q[0] * pz % P;
    var s1 = p[1] * qz * q[2] % P, s2 = q[1] * pz * p[2] % P;
    var h = mod(u2 - u1, P), r = mod(s2 - s1, P);
    if (h === ZERO) return r === ZERO ? double(p) : null;
    var hh = h * h % P, hhh = hh * h % P, v = u1 * hh % P;
    var x = mod(r * r - hhh - TWO * v, P);
    return [x, mod(r * (v - x) - s1 * hhh, P), h * p[2] * q[2] % P];
  }
  function timesG(k) {
    var out = null;
    k.toString(2).split('').forEach(function (bit) {
      out = double(out);
      if (bit === '1') out = add(out, G);
    });
    var z = inverse(out[2], P), zz = z * z % P;
    return [out[0] * zz % P, out[1] * zz * z % P];
  }

  function hex32(n) { return ('0'.repeat(64) + n.toString(16)).slice(-64); }
  function signedBytes(hex) {
    return hex.match(/../g).map(function (h) { var b = parseInt(h, 16); return b > 127 ? b - 256 : b; });
  }
  function base64url(data) { return Utilities.base64EncodeWebSafe(data).replace(/=+$/, ''); }
  function scalar(secret, message) {
    return mod(B('0x' + hex_(Utilities.computeHmacSha256Signature(message, secret))), N - ONE) + ONE;
  }

  function newKeys(seed) {
    var d = scalar(seed, 'vapid'), q = timesG(d);
    return { privateKey: hex32(d), publicKey: base64url(signedBytes('04' + hex32(q[0]) + hex32(q[1]))) };
  }
  function sign(message, privateKey) {
    var d = B('0x' + privateKey), digest = sha_(message), r, s;
    do {
      var k = scalar(privateKey, digest + Utilities.getUuid());
      r = timesG(k)[0] % N;
      s = inverse(k, N) * (B('0x' + digest) + r * d) % N;
    } while (r === ZERO || s === ZERO);
    return base64url(signedBytes(hex32(r) + hex32(s)));
  }
  function header(origin, contact, timeMs, privateKey, publicKey) {
    var token = base64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + base64url(JSON.stringify({
      aud: origin, exp: Math.floor(timeMs / 1000) + 43200, sub: contact
    }));
    return 'vapid t=' + token + '.' + sign(token, privateKey) + ', k=' + publicKey;
  }
  return { newKeys: newKeys, header: header };
})();
