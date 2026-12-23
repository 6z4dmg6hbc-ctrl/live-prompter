import { handleFetchPage } from "../lib/server/handlers.js";

export default async function handler(request) {
  return handleFetchPage(request);
}
