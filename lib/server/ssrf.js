import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_HOSTS = new Set(["localhost", "localhost.localdomain"]);

function ipv4ToInt(ip) {
  return ip.split(".").reduce((sum, part) => (sum << 8) + Number(part), 0) >>> 0;
}

function inCidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateIp(ip) {
  const value = String(ip || "").toLowerCase();
  if (!value) return true;
  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return true;
  if (value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) return true;
  if (value.startsWith("::ffff:")) return isPrivateIp(value.slice(7));
  if (isIP(value) !== 4) return isIP(value) === 0;
  return (
    inCidr(value, "0.0.0.0", 8) ||
    inCidr(value, "10.0.0.0", 8) ||
    inCidr(value, "127.0.0.0", 8) ||
    inCidr(value, "169.254.0.0", 16) ||
    inCidr(value, "172.16.0.0", 12) ||
    inCidr(value, "192.168.0.0", 16) ||
    inCidr(value, "100.64.0.0", 10) ||
    value === "169.254.169.254"
  );
}

export function hostnameBlocked(hostname) {
  const host = String(hostname || "").replace(/\.$/, "").toLowerCase();
  if (!host) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  if (isIP(host) && isPrivateIp(host)) return true;
  return false;
}

export async function assertPublicUrl(value, lookupImpl = lookup) {
  let parsed;
  try {
    parsed = new URL(String(value || ""));
  } catch {
    return { ok: false, error: "That webpage link is not valid." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Use an http or https webpage link." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "That webpage link is not allowed." };
  }
  if (hostnameBlocked(parsed.hostname)) {
    return { ok: false, error: "That webpage address is not allowed." };
  }
  if (!isIP(parsed.hostname)) {
    try {
      const records = await lookupImpl(parsed.hostname, { all: true });
      const list = Array.isArray(records) ? records : [records];
      if (!list.length || list.some((record) => isPrivateIp(record.address || record))) {
        return { ok: false, error: "That webpage address is not allowed." };
      }
    } catch {
      return { ok: false, error: "That webpage host could not be resolved." };
    }
  }
  return { ok: true, url: parsed.href };
}
