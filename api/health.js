import { handleHealth } from "../lib/server/handlers.js";

export default async function handler(request) {
  return handleHealth(request);
}
