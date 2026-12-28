import { handleStt } from "../lib/server/stt.js";

async function handler(request) {
  return handleStt(request);
}

export default { fetch: handler };
