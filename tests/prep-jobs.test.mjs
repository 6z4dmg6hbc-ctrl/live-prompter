import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import prepJobs from "../api/prep-jobs.js";
import { handlePrepJobs, isMissingBlobError } from "../lib/server/prep-jobs.js";
import { createPrepStore } from "../lib/server/prep-store.js";

function request(url, { method = "GET", body, passcode, authorization } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  if (authorization) headers.Authorization = authorization;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response) {
  return { status: response.status, body: await response.json() };
}

function tempStore() {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-prep-jobs-"));
  return {
    dir,
    store: createPrepStore({ env: {}, tmpDir: dir }),
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const documents = [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }];

test("api/prep-jobs exports a Vercel fetch handler", async () => {
  assert.equal(typeof prepJobs.fetch, "function");
  const missing = await read(await prepJobs.fetch(request("http://local/api/prep-jobs?id=missing&token=nope")));
  assert.equal(missing.status, 404);
});

test("creating a prep job stores the payload, posts a compact bridge, and returns tokens", async () => {
  const local = tempStore();
  const calls = [];
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          method: "POST",
          body: {
            goal: "Outage window",
            audience: "Ops",
            language: "en",
            documents,
            webhookUrl: "https://hooks.example/automations/webhook/prep",
            webhookKey: "webhook-secret",
          },
        }),
        {
          env: {},
          store: local.store,
          lookupImpl: async () => [{ address: "93.184.216.34" }],
          fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return new Response("{}", { status: 200 });
          },
        },
      ),
    );
    assert.equal(created.status, 200);
    assert.equal(created.body.ok, true);
    assert.equal(created.body.status, "processing");
    assert.ok(created.body.jobId);
    assert.ok(created.body.readToken);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://hooks.example/automations/webhook/prep");
    assert.equal(calls[0].options.headers.Authorization, "Bearer webhook-secret");
    assert.equal(calls[0].options.headers["Content-Type"], "application/json");
    const bridge = JSON.parse(calls[0].options.body);
    assert.equal(bridge.bridge, true);
    assert.equal(bridge.jobId, created.body.jobId);
    assert.match(bridge.payloadUrl, /action=payload/);
    assert.match(bridge.callbackUrl, /action=callback/);
    assert.ok(bridge.callbackToken);
    assert.ok(Buffer.byteLength(calls[0].options.body, "utf8") < 2048);

    const payload = await read(
      await handlePrepJobs(
        request(
          `https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=payload&token=${bridge.callbackToken}`,
        ),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(payload.status, 200);
    assert.equal(payload.body.goal, "Outage window");
    assert.equal(payload.body.documents[0].text.includes("112 MVA"), true);

    const deniedPayload = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=payload&token=wrong`),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(deniedPayload.status, 401);

    const polling = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=${created.body.readToken}`),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(polling.status, 200);
    assert.equal(polling.body.status, "processing");

    const badPoll = await read(
      await handlePrepJobs(request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=wrong`), {
        env: {},
        store: local.store,
      }),
    );
    assert.equal(badPoll.status, 401);

    const callbackDenied = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=callback`, {
          method: "POST",
          authorization: "Bearer wrong",
          body: { title: "Beats", markdown: "## Peak\n- 112 MVA" },
        }),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(callbackDenied.status, 401);

    const callback = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=callback`, {
          method: "POST",
          authorization: `Bearer ${bridge.callbackToken}`,
          body: { title: "Beats", markdown: "## Peak\n- 112 MVA" },
        }),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(callback.status, 200);
    assert.equal(callback.body.ok, true);

    const done = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=${created.body.readToken}`),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(done.body.status, "done");
    assert.equal(done.body.title, "Beats");
    assert.match(done.body.markdown, /112 MVA/);
  } finally {
    local.cleanup();
  }
});

test("server webhook env vars win over the request body, and callback errors are stored", async () => {
  const local = tempStore();
  const calls = [];
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          method: "POST",
          body: {
            documents,
            webhookUrl: "https://hooks.example/from-body",
            webhookKey: "body-key",
          },
        }),
        {
          env: {
            PROMPTER_WEBHOOK_URL: "https://hooks.example/from-server",
            PROMPTER_WEBHOOK_KEY: "server-key",
          },
          store: local.store,
          lookupImpl: async () => [{ address: "93.184.216.34" }],
          fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return new Response("{}", { status: 202 });
          },
        },
      ),
    );
    assert.equal(created.status, 200);
    assert.equal(calls[0].url, "https://hooks.example/from-server");
    assert.equal(calls[0].options.headers.Authorization, "Bearer server-key");
    const bridge = JSON.parse(calls[0].options.body);

    const failed = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=callback`, {
          method: "POST",
          authorization: `Bearer ${bridge.callbackToken}`,
          body: { error: "Grok Bot could not organize the notes." },
        }),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(failed.status, 200);

    const polled = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=${created.body.readToken}`),
        { env: {}, store: local.store },
      ),
    );
    assert.equal(polled.body.status, "error");
    assert.match(polled.body.error, /could not organize/);
  } finally {
    local.cleanup();
  }
});

test("prep jobs enforce the passcode, reject http webhooks, and 404 missing jobs", async () => {
  const local = tempStore();
  try {
    const denied = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          method: "POST",
          body: { documents, webhookUrl: "https://hooks.example/prep", webhookKey: "k" },
        }),
        { env: { APP_PASSCODE: "talk-pass" }, store: local.store },
      ),
    );
    assert.equal(denied.status, 401);

    const insecure = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          method: "POST",
          body: { documents, webhookUrl: "http://hooks.example/prep", webhookKey: "k" },
        }),
        {
          env: {},
          store: local.store,
          lookupImpl: async () => [{ address: "93.184.216.34" }],
        },
      ),
    );
    assert.equal(insecure.status, 400);

    const missing = await read(
      await handlePrepJobs(request("https://prompter.example/api/prep-jobs?id=no-such-job&token=abc"), {
        env: {},
        store: local.store,
      }),
    );
    assert.equal(missing.status, 404);
  } finally {
    local.cleanup();
  }
});

test("local filesystem fallback stores and reads prep job files", async () => {
  const local = tempStore();
  try {
    await local.store.put("prep-jobs/demo/state.json", JSON.stringify({ id: "demo", status: "processing" }));
    const raw = await local.store.get("prep-jobs/demo/state.json");
    assert.match(raw, /processing/);
    assert.equal(await local.store.get("prep-jobs/missing/state.json"), null);
  } finally {
    local.cleanup();
  }
});

test("missing Vercel blobs are treated as not found", () => {
  const named = new Error("The requested blob does not exist");
  named.name = "BlobNotFoundError";
  assert.equal(isMissingBlobError(named), true);
  assert.equal(isMissingBlobError({ status: 404, message: "gone" }), true);
  assert.equal(isMissingBlobError(new Error("network down")), false);
});

test("prep job reads map a missing blob to HTTP 404", async () => {
  const missing = new Error("The requested blob does not exist");
  missing.name = "BlobNotFoundError";
  const result = await read(
    await handlePrepJobs(request("https://prompter.example/api/prep-jobs?id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token=abc"), {
      env: {},
      store: {
        async get() {
          throw missing;
        },
        async put() {},
      },
    }),
  );
  assert.equal(result.status, 404);
});
