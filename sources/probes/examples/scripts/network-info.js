/*
 * network-info: how the machine the probe runs on is connected. Read-only, JavaScript only (no Python add-on), Windows
 * and Linux (macOS too, where it can).
 *
 * - the network interfaces that are up and have an address, with their IPv4 and IPv6 addresses, MAC address and MTU
 *   (Windows also lists filter drivers and miniports as "up" with no address: they are only counted);
 * - the default gateway (`route print` on Windows, `ip route` or /proc/net/route on Linux, `route -n get` on macOS);
 * - DNS: what each name in `dnsHosts` resolves to;
 * - ping, through the probe's ping helper (ImUtil), to each of `pingHosts`;
 * - a TCP connect to each `host:port` in `tcpTargets`, trying each address the name resolves to (IPv4 and IPv6).
 *
 * Sends a part for each section as it goes, with log lines, and uploads the whole report as a JSON file with the run's
 * result (probeClient.uploadFile). The result is a summary, with the file's description in `reportFile`.
 *
 * Every item is checked on its own: one that fails is reported with its error, and the rest still comes back.
 *
 * NEEDS FULL HOST ACCESS: it uses java.net, java.nio.file and ProcessBuilder. The probe's default is
 * `scripts.host-access=helpers`, which refuses them; the machine's owner sets
 * egradx.probe.client.scripts.host-access=full in the probe's settings file to run it (probes/examples/README.md). Under
 * helpers, com.egradx.probe.helpers.net.NetCheck (tcp, dns) and ImUtil (ping) do its DNS, ping and TCP checks.
 *
 * Parameters (all optional, in the work's Parameters JSON; a list may also be one comma-separated string):
 *   {
 *     "dnsHosts":   ["localhost", "example.com"],          default: this machine's name and localhost
 *     "pingHosts":  ["localhost", "192.168.1.1"],          default: localhost and the default gateway
 *     "tcpTargets": ["localhost:8080", "[::1]:9090"],      default: localhost:8080 and localhost:9090 (OIM's web and
 *                                                          probe ports, when you try it on one machine)
 *     "tcpTimeoutMs": 3000,
 *     "commandTimeoutSeconds": 10
 *   }
 */

var System = Java.type('java.lang.System');
var NetworkInterface = Java.type('java.net.NetworkInterface');
var InetAddress = Java.type('java.net.InetAddress');
var InetSocketAddress = Java.type('java.net.InetSocketAddress');
var Socket = Java.type('java.net.Socket');
var Files = Java.type('java.nio.file.Files');
var Paths = Java.type('java.nio.file.Paths');
var StandardCharsets = Java.type('java.nio.charset.StandardCharsets');
var ProcessBuilder = Java.type('java.lang.ProcessBuilder');
var TimeUnit = Java.type('java.util.concurrent.TimeUnit');
var ImUtil = Java.type('com.egradx.probe.helpers.net.ImUtil');

var errors = [];
var osName = String(System.getProperty('os.name'));
var isWindows = osName.indexOf('Windows') === 0;
var isLinux = osName.indexOf('Linux') === 0;
var isMac = osName.indexOf('Mac') === 0;

function param(name, fallback) {
  var value = serviceParameters.get(name);
  return value == null ? fallback : value;
}

/** A list parameter: a JSON list, or one comma-separated string. */
function listParam(name, fallback) {
  var value = serviceParameters.get(name);
  if (value == null) return fallback;
  if (typeof value === 'string') {
    return String(value).split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }
  var list = [];
  for (var i = 0; i < value.size(); i++) list.push(String(value.get(i)));
  return list;
}

var commandTimeout = Number(param('commandTimeoutSeconds', 10));
var tcpTimeoutMs = Number(param('tcpTimeoutMs', 3000));

/** A Java or JavaScript error, in one line. */
function describe(e) {
  try {
    if (e != null && typeof e.getMessage === 'function') {
      return String(e.getClass().getSimpleName()) + ': ' + String(e.getMessage());
    }
  } catch (ignored) { /* not a Java exception after all */ }
  return String(e && e.message ? e.message : e);
}

/** Runs one item; a failure becomes null and an entry in `errors`, never the end of the run. */
function safely(item, read) {
  try {
    return read();
  } catch (e) {
    var reason = describe(e);
    errors.push({ item: item, error: reason });
    log.warn('Could not check ' + item + ': ' + reason);
    return null;
  }
}

/** Runs a read-only command, without a shell, and returns its output; stopped after `commandTimeout` seconds. */
function command(args) {
  var out = Files.createTempFile('egradx-network-info-', '.txt');
  try {
    var builder = new ProcessBuilder(Java.to(args, 'java.lang.String[]'));
    builder.redirectErrorStream(true);
    builder.redirectOutput(out.toFile());
    var process = builder.start();
    process.getOutputStream().close();
    if (!process.waitFor(commandTimeout, TimeUnit.SECONDS)) {
      process.destroyForcibly();
      throw new Error(args[0] + ' did not answer in ' + commandTimeout + ' s');
    }
    var text = String(Files.readString(out, StandardCharsets.ISO_8859_1));
    if (process.exitValue() !== 0) {
      throw new Error(args[0] + ' exited with ' + process.exitValue() + ': ' + text.trim().substring(0, 200));
    }
    return text;
  } finally {
    Files.deleteIfExists(out);
  }
}

var IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
var hostName = safely('hostName', function () { return String(InetAddress.getLocalHost().getHostName()); });

// --- interfaces ---

log.info('Listing the network interfaces that are up');
var withoutAddress = 0;
var interfaces = safely('interfaces', function () {
  var list = [];
  var all = NetworkInterface.getNetworkInterfaces();
  while (all.hasMoreElements()) {
    var nic = all.nextElement();
    var entry = safely('interface ' + String(nic.getName()), function () {
      if (!nic.isUp()) return null;
      var mac = nic.getHardwareAddress();
      var macText = null;
      if (mac != null && mac.length > 0) {
        var parts = [];
        for (var i = 0; i < mac.length; i++) parts.push(('0' + (mac[i] & 0xff).toString(16)).slice(-2));
        macText = parts.join(':');
      }
      var ipv4 = [];
      var ipv6 = [];
      var addresses = nic.getInterfaceAddresses();
      for (var j = 0; j < addresses.size(); j++) {
        var ia = addresses.get(j);
        var address = ia.getAddress();
        if (address == null) continue;
        var item = { address: String(address.getHostAddress()), prefixLength: Number(ia.getNetworkPrefixLength()) };
        if (address.getAddress().length === 4) ipv4.push(item); else ipv6.push(item);
      }
      if (ipv4.length === 0 && ipv6.length === 0) {
        withoutAddress++;
        return null;
      }
      return {
        name: String(nic.getName()),
        displayName: String(nic.getDisplayName()),
        index: Number(nic.getIndex()),
        loopback: Boolean(nic.isLoopback()),
        virtual: Boolean(nic.isVirtual()),
        pointToPoint: Boolean(nic.isPointToPoint()),
        mtu: Number(nic.getMTU()),
        mac: macText,
        ipv4: ipv4,
        ipv6: ipv6
      };
    });
    if (entry) list.push(entry);
  }
  list.sort(function (a, b) { return a.index - b.index; });
  return list;
});
probeClient.sendInterimData({ section: 'interfaces', interfaces: interfaces, upWithoutAddress: withoutAddress }, false);
if (withoutAddress > 0) log.info(withoutAddress + ' more interface(s) are up with no address (filter drivers, miniports): left out');
if (interfaces) {
  interfaces.forEach(function (nic) {
    log.info('Interface ' + nic.name + ' (' + nic.displayName + '): '
        + nic.ipv4.map(function (a) { return a.address + '/' + a.prefixLength; }).concat(
          nic.ipv6.map(function (a) { return a.address + '/' + a.prefixLength; })).join(', ')
        + (nic.mac ? ', MAC ' + nic.mac : '') + ', MTU ' + nic.mtu);
  });
}

// --- the default gateway ---

log.info('Finding the default gateway');
var gateway = safely('gateway', function () {
  if (isWindows) {
    // "0.0.0.0  0.0.0.0  <gateway>  <interface>  <metric>": numbers only, so it reads the same in every language.
    var routes = [];
    command(['route', 'print', '-4', '0.0.0.0']).split(/\r?\n/).forEach(function (line) {
      var m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)\s+(\S+)\s+(\d+)\s*$/.exec(line);
      if (m && IPV4.test(m[1])) routes.push({ address: m[1], interfaceAddress: m[2], metric: Number(m[3]) });
    });
    routes.sort(function (a, b) { return a.metric - b.metric; });
    return routes.length ? { address: routes[0].address, interfaceAddress: routes[0].interfaceAddress, via: 'route print', all: routes } : null;
  }
  if (isLinux) {
    try {
      var m = /default via (\S+)(?: dev (\S+))?/.exec(command(['ip', 'route', 'show', 'default']));
      if (m) return { address: m[1], interfaceName: m[2] || null, via: 'ip route' };
    } catch (noIp) {
      log.info('ip route did not answer (' + describe(noIp) + '); reading /proc/net/route');
    }
    // /proc/net/route: the gateway in hexadecimal, little-endian, on the line whose destination is 00000000.
    var lines = String(Files.readString(Paths.get('/proc/net/route'), StandardCharsets.ISO_8859_1)).split('\n');
    for (var i = 1; i < lines.length; i++) {
      var f = lines[i].trim().split(/\s+/);
      if (f.length > 2 && f[1] === '00000000' && f[2] !== '00000000') {
        var hex = f[2];
        var ip = [6, 4, 2, 0].map(function (k) { return parseInt(hex.substr(k, 2), 16); }).join('.');
        return { address: ip, interfaceName: f[0], via: '/proc/net/route' };
      }
    }
    return null;
  }
  if (isMac) {
    var g = /gateway:\s*(\S+)/.exec(command(['route', '-n', 'get', 'default']));
    return g ? { address: g[1], via: 'route -n get default' } : null;
  }
  return null;
});
probeClient.sendInterimData({ section: 'gateway', gateway: gateway }, false);
log.info(gateway ? 'Default gateway: ' + gateway.address + ' (from ' + gateway.via + ')' : 'No default gateway found');

// --- DNS ---

var dnsHosts = listParam('dnsHosts', listParam('dnsHost', [hostName, 'localhost'].filter(function (h) { return h; })));
log.info('Resolving ' + dnsHosts.join(', '));
var dns = dnsHosts.map(function (name) {
  var started = System.nanoTime();
  try {
    var found = InetAddress.getAllByName(name);
    var addresses = [];
    for (var i = 0; i < found.length; i++) addresses.push(String(found[i].getHostAddress()));
    var ms = Math.round(Number(System.nanoTime() - started) / 1e5) / 10;
    log.info('DNS ' + name + ' -> ' + addresses.join(', ') + ' (' + ms + ' ms)');
    return { host: name, resolved: true, addresses: addresses, ms: ms };
  } catch (e) {
    log.warn('DNS ' + name + ' did not resolve: ' + describe(e));
    return { host: name, resolved: false, error: describe(e) };
  }
});
probeClient.sendInterimData({ section: 'dns', dns: dns }, false);

// --- ping ---

var pingHosts = listParam('pingHosts', ['localhost'].concat(gateway ? [gateway.address] : []));
log.info('Pinging ' + pingHosts.join(', '));
var ping = pingHosts.map(function (target) {
  try {
    var state = String(ImUtil.ping(target));   // two echoes, two seconds each: ONLINE or OFFLINE
    log.info('Ping ' + target + ': ' + state);
    return { host: target, state: state };
  } catch (e) {
    log.warn('Ping ' + target + ' failed: ' + describe(e));
    return { host: target, state: null, error: describe(e) };
  }
});
probeClient.sendInterimData({ section: 'ping', ping: ping }, false);

// --- TCP ---

var tcpTargets = listParam('tcpTargets', ['localhost:8080', 'localhost:9090']);
log.info('Connecting over TCP to ' + tcpTargets.join(', '));
var tcp = tcpTargets.map(function (target) {
  var m = /^\[(.+)\]:(\d+)$/.exec(target) || /^([^:]+):(\d+)$/.exec(target);
  if (!m) {
    log.warn('TCP ' + target + ': not host:port');
    return { target: target, open: false, error: 'Not host:port (use [address]:port for IPv6)' };
  }
  var candidates;
  try {
    candidates = InetAddress.getAllByName(m[1]);
  } catch (e) {
    log.warn('TCP ' + target + ': the name does not resolve: ' + describe(e));
    return { target: target, open: false, error: describe(e) };
  }
  // Each address in turn, as a browser does: "localhost" is 127.0.0.1 and ::1, and a server may listen on only one.
  var refused = [];
  for (var i = 0; i < candidates.length; i++) {
    var socket = new Socket();
    var started = System.nanoTime();
    var address = String(candidates[i].getHostAddress());
    try {
      socket.connect(new InetSocketAddress(candidates[i], Number(m[2])), tcpTimeoutMs);
      var ms = Math.round(Number(System.nanoTime() - started) / 1e5) / 10;
      log.info('TCP ' + target + ': open (' + address + ', ' + ms + ' ms)');
      return { target: target, open: true, address: address, ms: ms };
    } catch (e) {
      refused.push(address + ': ' + describe(e));
    } finally {
      try { socket.close(); } catch (ignored) { /* already closed */ }
    }
  }
  log.warn('TCP ' + target + ': closed or unreachable (' + refused.join('; ') + ')');
  return { target: target, open: false, error: refused.join('; ') };
});
probeClient.sendInterimData({ section: 'tcp', tcp: tcp }, false);

// --- the report, as a file uploaded with the result ---

var report = {
  generatedAt: new Date().toISOString(),
  host: hostName,
  os: osName + ' ' + String(System.getProperty('os.version')) + ' ' + String(System.getProperty('os.arch')),
  interfaces: interfaces,
  gateway: gateway,
  dns: dns,
  ping: ping,
  tcp: tcp,
  errors: errors
};

var reportFile = safely('reportFile', function () {
  var safeHost = String(hostName || 'probe').replace(/[^A-Za-z0-9._-]/g, '_');
  var stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');   // 20261116T143012
  var dir = Files.createTempDirectory('egradx-network-info-');
  var path = dir.resolve('network-info-' + safeHost + '-' + stamp + '.json');
  try {
    Files.writeString(path, JSON.stringify(report, null, 2) + '\n', StandardCharsets.UTF_8);
    // The probe copies the file at once, so it can be deleted straight after.
    var d = probeClient.uploadFile(String(path.toString()));
    var described = {
      resourceId: d.get('resourceId') == null ? null : String(d.get('resourceId')),
      resourceName: d.get('resourceName') == null ? null : String(d.get('resourceName')),
      resourceType: d.get('resourceType') == null ? null : String(d.get('resourceType')),
      resourceSize: d.get('resourceSize') == null ? null : Number(d.get('resourceSize'))
    };
    if (d.get('error') != null) described.error = String(d.get('error'));
    log.info('Uploading the report: ' + described.resourceName + ', ' + described.resourceSize + ' bytes'
        + (described.error ? ' (' + described.error + ')' : ''));
    return described;
  } finally {
    Files.deleteIfExists(path);
    Files.deleteIfExists(dir);
  }
});

var up = interfaces ? interfaces.filter(function (n) { return !n.loopback; }) : [];
var result = {
  host: hostName,
  interfacesUp: interfaces ? interfaces.length : null,
  upWithoutAddress: withoutAddress,
  interfaces: up.map(function (n) {
    return { name: n.name, displayName: n.displayName, ipv4: n.ipv4.map(function (a) { return a.address; }),
      ipv6: n.ipv6.map(function (a) { return a.address; }), mac: n.mac, mtu: n.mtu };
  }),
  gateway: gateway ? gateway.address : null,
  dns: dns,
  ping: ping,
  tcp: tcp,
  reportFile: reportFile,
  errors: errors
};
log.info('network-info done' + (errors.length ? ', with ' + errors.length + ' item(s) not checked' : ''));
result
