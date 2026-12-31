/*
 * device-info: what the machine the probe runs on is. Read-only, JavaScript only (no Python add-on), Windows and Linux
 * (macOS too, where it can).
 *
 * Returns one structured result:
 *   { host, os, cpu, memory, disks, uptime, user, timeZone, java, errors }
 * and sends three parts as it goes (system, memory, disks), with a log line for each step.
 *
 * Every item is read on its own: one that can't be read is null, with the reason in `errors`, and the rest still comes
 * back. NEEDS FULL HOST ACCESS: it uses Java classes, and three read-only commands where Java has no answer (the CPU's
 * name on Windows and macOS, and the machine's uptime on Windows and macOS). The probe's default is
 * `scripts.host-access=helpers`, which refuses them; the machine's owner sets
 * egradx.probe.client.scripts.host-access=full in the probe's settings file to run it (probes/examples/README.md).
 *
 * Parameters (all optional, in the work's Parameters JSON):
 *   { "commandTimeoutSeconds": 10 }   how long each of those commands may take
 */

var System = Java.type('java.lang.System');
var ManagementFactory = Java.type('java.lang.management.ManagementFactory');
var InetAddress = Java.type('java.net.InetAddress');
var FileSystems = Java.type('java.nio.file.FileSystems');
var Files = Java.type('java.nio.file.Files');
var StandardCharsets = Java.type('java.nio.charset.StandardCharsets');
var ProcessBuilder = Java.type('java.lang.ProcessBuilder');
var TimeUnit = Java.type('java.util.concurrent.TimeUnit');
var TimeZone = Java.type('java.util.TimeZone');
var ZoneId = Java.type('java.time.ZoneId');
var ZonedDateTime = Java.type('java.time.ZonedDateTime');
var Paths = Java.type('java.nio.file.Paths');
// com.sun.management's view of the operating system: the machine's memory and CPU load, not only the probe's.
var SunOsBean = Java.type('com.sun.management.OperatingSystemMXBean');

var errors = [];
var osName = String(System.getProperty('os.name'));
var isWindows = osName.indexOf('Windows') === 0;
var isLinux = osName.indexOf('Linux') === 0;
var isMac = osName.indexOf('Mac') === 0;

function param(name, fallback) {
  var value = serviceParameters == null ? null : serviceParameters.get(name);
  return value == null ? fallback : value;
}
var commandTimeout = Number(param('commandTimeoutSeconds', 10));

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
    log.warn('Could not read ' + item + ': ' + reason);
    return null;
  }
}

/**
 * Runs a read-only command, without a shell, and returns what it printed (stdout and stderr together). The output goes
 * to a temporary file, so a long one can't block the command; the command is stopped after `commandTimeout` seconds.
 */
function command(args) {
  var out = Files.createTempFile('egradx-device-info-', '.txt');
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
    var text = Files.readString(out, StandardCharsets.ISO_8859_1);
    if (process.exitValue() !== 0) {
      throw new Error(args[0] + ' exited with ' + process.exitValue() + ': ' + String(text).trim().substring(0, 200));
    }
    return String(text);
  } finally {
    Files.deleteIfExists(out);
  }
}

function readText(path) {
  return String(Files.readString(Paths.get(path), StandardCharsets.ISO_8859_1));
}

function gib(bytes) {
  return bytes == null ? null : Math.round(Number(bytes) / 1073741824 * 100) / 100;
}

function duration(seconds) {
  if (seconds == null) return null;
  var s = Math.floor(seconds);
  var days = Math.floor(s / 86400);
  var hours = Math.floor((s % 86400) / 3600);
  var minutes = Math.floor((s % 3600) / 60);
  return (days > 0 ? days + 'd ' : '') + hours + 'h ' + minutes + 'm';
}

// --- system: host, OS, CPU, user, time zone, Java ---

log.info('Reading the system: host, OS, CPU, user, time zone and Java');

var host = safely('host', function () {
  var local = InetAddress.getLocalHost();
  return {
    name: String(local.getHostName()),
    canonicalName: String(local.getCanonicalHostName()),
    address: String(local.getHostAddress())
  };
});

var os = safely('os', function () {
  return {
    name: osName,
    version: String(System.getProperty('os.version')),
    arch: String(System.getProperty('os.arch'))
  };
});

var cpu = {
  model: safely('cpu.model', function () {
    if (isLinux) {
      var lines = readText('/proc/cpuinfo').split('\n');
      for (var i = 0; i < lines.length; i++) {
        var m = /^(model name|Hardware|Processor|cpu model)\s*:\s*(.+)$/.exec(lines[i]);
        if (m) return m[2].trim();
      }
      return null;
    }
    if (isWindows) {
      // The processor's brand string, read from the registry (read-only).
      var text = command(['reg', 'query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0', '/v', 'ProcessorNameString']);
      var found = /ProcessorNameString\s+REG_SZ\s+(.+)/.exec(text);
      return found ? found[1].trim() : String(System.getenv('PROCESSOR_IDENTIFIER'));
    }
    if (isMac) {
      return command(['sysctl', '-n', 'machdep.cpu.brand_string']).trim();
    }
    return null;
  }),
  logicalProcessors: safely('cpu.logicalProcessors', function () {
    return Java.type('java.lang.Runtime').getRuntime().availableProcessors();
  }),
  systemLoadPercent: safely('cpu.systemLoadPercent', function () {
    var load = ManagementFactory.getPlatformMXBean(SunOsBean.class).getCpuLoad();
    return load < 0 ? null : Math.round(load * 1000) / 10;
  })
};

var user = safely('user', function () {
  var name = String(System.getProperty('user.name'));
  var domain = isWindows ? System.getenv('USERDOMAIN') : null;
  return {
    name: name,
    domain: domain == null ? null : String(domain),
    home: String(System.getProperty('user.home'))
  };
});

var timeZone = safely('timeZone', function () {
  var zone = ZoneId.systemDefault();
  var now = ZonedDateTime.now(zone);
  return {
    id: String(zone.getId()),
    displayName: String(TimeZone.getDefault().getDisplayName()),
    utcOffset: String(now.getOffset().getId()),
    localTime: String(now.toLocalDateTime().withNano(0))
  };
});

var javaInfo = safely('java', function () {
  var runtime = ManagementFactory.getRuntimeMXBean();
  return {
    version: String(System.getProperty('java.version')),
    vendor: String(System.getProperty('java.vendor')),
    vm: String(System.getProperty('java.vm.name')),
    home: String(System.getProperty('java.home')),
    probeUptime: duration(runtime.getUptime() / 1000)
  };
});

probeClient.sendInterimData({ section: 'system', host: host, os: os, cpu: cpu, user: user, timeZone: timeZone, java: javaInfo }, false);
log.info('System: ' + (host ? host.name : '?') + ', ' + (os ? os.name + ' ' + os.version + ' ' + os.arch : '?')
    + ', ' + cpu.logicalProcessors + ' logical processors');

// --- memory ---

log.info('Reading memory');
var memory = safely('memory', function () {
  var bean = ManagementFactory.getPlatformMXBean(SunOsBean.class);
  var total = Number(bean.getTotalMemorySize());
  var free = Number(bean.getFreeMemorySize());
  return {
    totalBytes: total,
    freeBytes: free,
    totalGiB: gib(total),
    freeGiB: gib(free),
    usedPercent: total > 0 ? Math.round((total - free) / total * 1000) / 10 : null,
    swapTotalGiB: gib(bean.getTotalSwapSpaceSize()),
    swapFreeGiB: gib(bean.getFreeSwapSpaceSize())
  };
});
probeClient.sendInterimData({ section: 'memory', memory: memory }, false);
if (memory) log.info('Memory: ' + memory.freeGiB + ' GiB free of ' + memory.totalGiB + ' GiB');

// --- disks ---

log.info('Reading disks');
// Kernel and virtual file systems on Linux that are not disks.
var notDisks = ['proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'cgroup', 'cgroup2', 'securityfs', 'pstore', 'bpf',
  'debugfs', 'tracefs', 'mqueue', 'hugetlbfs', 'configfs', 'fusectl', 'autofs', 'binfmt_misc', 'nsfs', 'squashfs',
  'efivarfs', 'rpc_pipefs', 'ramfs', 'overlay'];
function disk(mount, store, total, free) {
  return {
    mount: mount,
    label: store == null ? null : String(store.name()),
    type: store == null ? null : String(store.type()),
    totalGiB: gib(total),
    freeGiB: gib(free),
    usedPercent: total > 0 ? Math.round((total - free) / total * 1000) / 10 : null
  };
}
var disks = safely('disks', function () {
  var list = [];
  if (isWindows) {
    // Each drive letter. A drive with no disk in it (a card reader, a DVD drive) has no size, and is left out.
    var roots = FileSystems.getDefault().getRootDirectories().iterator();
    while (roots.hasNext()) {
      var root = roots.next();
      var entry = safely('disk ' + String(root.toString()), function () {
        var file = root.toFile();
        var total = Number(file.getTotalSpace());
        if (total === 0) return null;
        var store = null;
        try { store = Files.getFileStore(root); } catch (noLabel) { /* the sizes are enough */ }
        return disk(String(root.toString()), store, total, Number(file.getUsableSpace()));
      });
      if (entry) list.push(entry);
    }
    return list;
  }
  var seen = {};
  var stores = FileSystems.getDefault().getFileStores().iterator();
  while (stores.hasNext()) {
    var store = stores.next();
    var text = String(store.toString());   // "/home (/dev/sda2)"
    var item = safely('disk ' + text, function () {
      var type = String(store.type());
      var total = Number(store.getTotalSpace());
      if (total === 0 || notDisks.indexOf(type) >= 0) return null;
      var key = String(store.name()) + '|' + total;   // the same device mounted twice counts once
      if (seen[key]) return null;
      seen[key] = true;
      return disk(text.replace(/\s*\(.*\)$/, ''), store, total, Number(store.getUsableSpace()));
    });
    if (item) list.push(item);
  }
  return list;
});
probeClient.sendInterimData({ section: 'disks', disks: disks }, false);
if (disks) {
  disks.forEach(function (d) {
    log.info('Disk ' + d.mount + (d.label ? ' ' + d.label : '') + ' (' + d.type + '): ' + d.freeGiB + ' GiB free of ' + d.totalGiB + ' GiB');
  });
}

// --- uptime: the machine's, not the probe's ---

log.info('Reading the uptime');
var uptimeSeconds = safely('uptime', function () {
  if (isLinux) {
    return Math.floor(Number(readText('/proc/uptime').split(' ')[0]));
  }
  if (isWindows) {
    // Seconds since the last boot, from WMI, through Windows PowerShell (read-only).
    var text = command(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
      '[int64]((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalSeconds']);
    return Number(text.trim());
  }
  if (isMac) {
    var boot = /sec = (\d+)/.exec(command(['sysctl', '-n', 'kern.boottime']));
    return boot ? Math.floor(Date.now() / 1000) - Number(boot[1]) : null;
  }
  return null;
});
var uptime = uptimeSeconds == null ? null : {
  seconds: uptimeSeconds,
  text: duration(uptimeSeconds),
  bootedAt: new Date(Date.now() - uptimeSeconds * 1000).toISOString()
};
if (uptime) log.info('Up for ' + uptime.text);

var result = {
  host: host,
  os: os,
  cpu: cpu,
  memory: memory,
  disks: disks,
  uptime: uptime,
  user: user,
  timeZone: timeZone,
  java: javaInfo,
  errors: errors
};
log.info('device-info done' + (errors.length ? ', with ' + errors.length + ' item(s) not read' : ''));
result
