import { handleHealth } from "../lib/server/handlers.js";

async function handler(request) {
  return handleHealth(request);
}

export default { fetch: handler };
