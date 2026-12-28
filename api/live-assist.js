import { handleLiveAssist } from "../lib/server/handlers.js";

async function handler(request) {
  return handleLiveAssist(request);
}

export default { fetch: handler };
