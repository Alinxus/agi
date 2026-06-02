const dns = require("node:dns")

const pinnedHosts = new Map([
  ["api.cloudflare.com", { address: "104.19.192.175", family: 4 }],
])

const originalLookup = dns.lookup.bind(dns)
dns.lookup = function lookup(hostname, options, callback) {
  const pinned = pinnedHosts.get(String(hostname).toLowerCase())
  if (!pinned) return originalLookup(hostname, options, callback)

  if (typeof options === "function") {
    process.nextTick(options, null, pinned.address, pinned.family)
    return undefined
  }

  if (options && options.all) {
    process.nextTick(callback, null, [pinned])
    return undefined
  }

  process.nextTick(callback, null, pinned.address, pinned.family)
  return undefined
}

if (dns.promises?.lookup) {
  const originalPromiseLookup = dns.promises.lookup.bind(dns.promises)
  dns.promises.lookup = async function lookup(hostname, options) {
    const pinned = pinnedHosts.get(String(hostname).toLowerCase())
    if (!pinned) return originalPromiseLookup(hostname, options)
    return options && options.all ? [pinned] : pinned
  }
}
