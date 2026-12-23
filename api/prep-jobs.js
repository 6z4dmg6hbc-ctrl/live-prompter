import { handlePrepJobs } from "../lib/server/prep-jobs.js";

async function handler(request) {
  return handlePrepJobs(request);
}

export default { fetch: handler };
