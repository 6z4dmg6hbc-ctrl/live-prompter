import { handleLibrary } from "../lib/server/library.js";

async function handler(request) {
  return handleLibrary(request);
}

export default { fetch: handler };
