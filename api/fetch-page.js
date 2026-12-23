import { handleFetchPage } from "../lib/server/handlers.js";

async function handler(request) {
  return handleFetchPage(request);
}

export default { fetch: handler };
