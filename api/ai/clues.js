import { handleClues } from "../../lib/server/handlers.js";

async function handler(request) {
  return handleClues(request);
}

export default { fetch: handler };
