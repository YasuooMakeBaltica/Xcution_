// Works out each visitor's real IP address.
//
// On Render the site sits behind Render's own proxy, which sits behind
// Cloudflare. Each one adds the address it got the request from to the end of
// the X-Forwarded-For header. Reading that list from the right and skipping
// entries added by Render (private addresses) and Cloudflare leaves the visitor,
// as Cloudflare saw them. A visitor can put made-up entries in the header, but
// only at the start of the list, which is never reached.
const net = require('net');

// Cloudflare's published ranges (https://www.cloudflare.com/ips/).
const CLOUDFLARE_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
const CLOUDFLARE_V6 = [
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];
// Addresses that never belong to a visitor on the internet (Render's own network, this machine…).
const PRIVATE_V4 = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10'];
const PRIVATE_V6 = ['::1/128', 'fc00::/7', 'fe80::/10'];

const proxies = new net.BlockList();
for (const range of [...CLOUDFLARE_V4, ...PRIVATE_V4]) {
  const [ip, bits] = range.split('/');
  proxies.addSubnet(ip, Number(bits), 'ipv4');
}
for (const range of [...CLOUDFLARE_V6, ...PRIVATE_V6]) {
  const [ip, bits] = range.split('/');
  proxies.addSubnet(ip, Number(bits), 'ipv6');
}

// "::ffff:1.2.3.4" (an IPv4 address written the IPv6 way) becomes "1.2.3.4".
function plainIp(addr) {
  const text = String(addr || '').trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  return mapped ? mapped[1] : text;
}

function isProxy(addr) {
  const ip = plainIp(addr);
  const version = net.isIP(ip);
  if (!version) return false;
  return proxies.check(ip, version === 4 ? 'ipv4' : 'ipv6');
}

// For Express's "trust proxy" setting. Entry 0 is whoever connected to the
// site directly, which on Render is always Render's proxy.
function trustProxy(addr, i) {
  return i === 0 || isProxy(addr);
}

// The visitor's address, as stored and shown to admins.
function clientIp(req) {
  return plainIp(req.ip).slice(0, 64);
}

module.exports = { trustProxy, clientIp, plainIp, isProxy };
