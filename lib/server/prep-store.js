import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { envOf } from "./http.js";

const KEY_PATTERN = /^[a-zA-Z0-9._/-]+$/;

export function isMissingBlobError(error) {
  if (!error) return false;
  if (error.name === "BlobNotFoundError") return true;
  if (Number(error.status) === 404 || Number(error.statusCode) === 404) return true;
  const message = String(error.message || error);
  return /requested blob does not exist/i.test(message) || /\b404\b/.test(message);
}

function assertSafeKey(key) {
  const value = String(key || "");
  if (!KEY_PATTERN.test(value) || value.includes("..") || value.startsWith("/")) {
    throw Object.assign(new Error("Invalid prep job key."), { status: 400 });
  }
  return value;
}

async function readStream(stream) {
  if (!stream) return "";
  if (typeof stream.text === "function") return stream.text();
  return new Response(stream).text();
}

export function createLocalPrepStore({ tmpDir } = {}) {
  const root = tmpDir || path.join(tmpdir(), "live-prompter-prep-jobs");
  return {
    kind: "local",
    async put(key, value) {
      const safe = assertSafeKey(key);
      const file = path.join(root, safe);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, String(value), "utf8");
    },
    async get(key) {
      const safe = assertSafeKey(key);
      try {
        return await readFile(path.join(root, safe), "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
  };
}

export function createBlobPrepStore({ token, blobImpl } = {}) {
  return {
    kind: "blob",
    async put(key, value) {
      const safe = assertSafeKey(key);
      const blob = blobImpl || (await import("@vercel/blob"));
      await blob.put(safe, String(value), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json; charset=utf-8",
        token,
      });
    },
    async get(key) {
      const safe = assertSafeKey(key);
      const blob = blobImpl || (await import("@vercel/blob"));
      try {
        const result = await blob.get(safe, { access: "private", useCache: false, token });
        if (!result || result.statusCode === 404) return null;
        if (result.statusCode && result.statusCode !== 200) {
          throw Object.assign(new Error(`Blob read failed (${result.statusCode}).`), { status: result.statusCode });
        }
        return readStream(result.stream);
      } catch (error) {
        if (isMissingBlobError(error)) return null;
        throw error;
      }
    },
  };
}

export function createPrepStore({ env, tmpDir, blobImpl } = {}) {
  const resolved = envOf(env);
  if (resolved.BLOB_READ_WRITE_TOKEN) {
    return createBlobPrepStore({ token: resolved.BLOB_READ_WRITE_TOKEN, blobImpl });
  }
  return createLocalPrepStore({ tmpDir });
}
