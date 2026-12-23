import { handlePrep } from "../../lib/server/handlers.js";

async function handler(request) {
  return handlePrep(request);
}

export default { fetch: handler };
